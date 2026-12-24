# Session notes

Incidental findings, deferred (see AGENTS.md).

## markdown-editor

- (m5 final-pass fix, bridge off) A holder answered not live (the sharer
  live on the note by another link) edits the note as an ordinary write;
  the sharer's live save of the same note reaching its store meanwhile
  makes its save a conflict: its words go to a conflict copy beside the
  note (with the notice), not merged into it (1 in 2 runs of
  `final-m5-share-coverage-a2-bridge-off-live-with-one`). Nothing lost,
  but a three-way merge of two not-live writers' versions would keep them
  in the note.
- (m5 suggest, post-acceptance) Firefox, the acceptance shot
  `m5-accept-suggest-4-colours-host-light-firefox.png`: with a word
  selected to comment on ("command"), a small "⋯" box stands over
  "settings)," on the line under it. It is the comments' chrome (the
  selection's menu button by the selected word), not the suggestions'
  (looked at ten minutes; nothing of live/ draws a "⋯"). For the comments
  stream.

- (m5 suggest) After joining by the title bar, the field keeps the link
  and its dropdown stays open over the note while the person types in the
  note; it takes the clicks meant for what is under it (a suggestion's ×
  was a row's press). Escape in the field closes it (the scenarios do
  that, `closeTitleBarList`).
- (m5 suggest) A whole-vault share of the demo (its snapshot, hundreds of
  files) takes 15-50 s to make on this VM and the joiner's note up to 60 s
  to arrive (Firefox, under load); the joiner's file search answers late
  while it replicates.
- (m5 suggest) The fence input rule `^```name\s$` never fires when typed
  key by key: the bare ```` ``` ```` rule takes the third backtick first and
  opens the field. Only a pasted or IME-inserted `` ```name `` reaches it.
- (m5 suggest) `acc3-away30-edit` and `accept-settings-sides-*` fail now
  and then at the base (a4b90929) too (1 of 2 runs, three runs, both
  browsers at 2 workers): the second `settings` typed in the peer's title
  bar enters the settings mode without its "Open the settings file" row,
  and `openSettingsFile` waits for it.
- (m5 doodle-2) A doodle made while live (after the note was shared)
  names a file outside the share's paths: the share's closure is taken
  when the share is made, and the live writer writes the new file to the
  sharer's vault alone. Once live stops, the joiner's window on it is
  read-only (`outsideShare()`, codeblock.ts) and neither side's strokes
  reach the other. The same for any fence naming a file made while live.
  Open scenario `doodle-2-off-line-made-live`.
- (m5 doodle-2) A named fence's file changed by a share's sync while not
  live is not taken into its open window (codeblock's `fileChangeBus`
  hears only other views' saves); the note is read again, the window
  keeps its text. Doodles now follow their file's log
  (`followDoodleFile`); text fences do not (TODO there).
- (m5 doodle-2) The demo's relay client has no reconnect (ws.ts's TODO),
  and Playwright's `context.setOffline(true)` does not close a WebSocket
  already open in Chromium: a scenario partitions with
  `context.routeWebSocket` holding frames (accept-doodle-2's
  `partition`).
- (m5 share-coverage) Scenarios: `pasteIntoNote` straight after Enter in
  a list loses the paste on a joiner now and then (the size check sees the
  new item and passes, or the paste never lands); wait `idle` after the
  Enter first.
- (m5 share-coverage, after the rebase on comments-3) Chromium: the
  comment key (Ctrl+Alt+M) pressed on a word just selected on a host right
  after sharing opens no composer now and then (seen 2 in 8 in
  `share-coverage-*-crosses-*`); a second press does. Not looked into.
- (m5 share-coverage acceptance) A holder got a conflict copy ("written
  outside live mode while it was live") when the owner's tab went away
  with one share: the owner's last save reaches the share after the
  holder has become the writer, so the holder's put is on an old base.
  The live writer's hand-over, not the coverage or the bridge; not fixed.
- (m5 share-coverage acceptance) The owner's proposed-file bar for a
  contributor's ```` ```md secret.md ```` typed key by key says "new file"
  though secret.md exists, and is drawn two blocks above its fence; the
  contributor sees no proposal on its side. `![[secret]]` typed key by key
  stays literal text. The owner's rename of secret.md leaves the
  contributor's `![[secret]]` on the old name (the rename rewrote only
  the owner's vault copy before the share's sync). Not looked into.
- (m5 share-coverage) Two shares of one note: a B contributor's plain
  (not live) save is a version by a key A does not know, so A's log
  refuses it and A's copy of the file lags the vault until the owner's
  next write. Predates the bridge.
- (m5 share-coverage) A `contribute` grant may create a file at any
  non-hidden path in its share's log (`Create new file`); it replicates
  nowhere unless covered, but it sits in the contributor's own copy.
- (m5 share-coverage) A comment's author is its file name (`theo
  2026-… .md`), which any commenter of a share may write: a comment can
  be posted in another's name. Reactions files are now bound to the
  writer's key; comment files would need the same (naming and reading
  every comment by key), not done.
- (m5 share-coverage) Every demo joiner is `guest`: two joiners' reactions
  on one comment folder write the same `guest.reactions.jsonl`, and the
  second lands as a conflict copy.

- (doodle, m4) codeblock.test.ts "writes a fence typed with ``` and no
  language as a plain one" fails now and then in its file at this tip's
  parent too (1 of 3 runs): nothing typed after the stub before it was
  given up by Escape. Passes alone.
- (doodle, m4) In Firefox, `codeblock.test.ts` fails 3 of 19 (the ```
  plain fence, ArrowDown/ArrowUp through a block, copy/cut in
  CodeMirror) at 0252f6d3 as at this tip: Chromium-written cases.
- (doodle, m4) The title bar: a doodle's bare file name typed without
  `attachments/` and Enter creates a new empty file of that name (the
  "Create new file" row ranks first) rather than opening
  `attachments/doodle-<id>.svg`: the title bar's ranking, for any file
  in a folder.
- (doodle, m4) A fence's tab caps its field at 28ch (`toolbar-core.ts`):
  every long named fence's name shows cut (a doodle's
  `attachments/doodle-<id>.svg`, 26 characters, now fits).
- (doodle, m4) `visible.test.ts` "a link preview's card" fails now and
  then beside other files under load (load average ~40); passes alone.
- (doodle, m4) A fence named by a missing file is created empty by
  codeblock (`create`), and the empty text replaces the fence's body: a
  note brought from elsewhere loses its named fences' code (read from
  codeblock's open, `keep`; not reproduced for code fences). Doodles
  write the file from the fence first (`writeMissing`); other fences do not.
- (doodle, m4) A peer's `/doodle` while live names a file the share does
  not cover: the sharer sees the proposed-file row (✓ to write it), as for
  any fence a peer names (files-collab's rule); the drawing works in the
  note meanwhile.

- Firefox, `code-tabs.test.ts` "keeps the caret out of hidden blocks"
  and its nested twin fail alone at the base tip's `codeblock.ts` too
  (2 of 14, `63b07a90`): pre-existing.
- In a fence, a peer's caret tag (`cm-peer-caret-name`, above the line)
  covers the line above's code: it hides what it stands over (acceptance
  shot `1-fence-firefox`, "= beta" under the tag).
- Firefox: Shift+ArrowLeft across an italic's edge takes one extra press
  (6 presses for 5 characters, `accept-ps-1-list-item`'s log).
- Firefox: a drag that starts on a space before plain text and runs into
  bold stops at the bold's edge (the selection was " see").
- (load: cause found, m4-load.md.) Under `?timing=fast` the live
  connection was replaced every 0.5 s: `connectPeers` keyed the link's
  `ws:<key>` apart from the key, so every heartbeat dialled the host again.
- Firefox, `selection-menu.test.ts` "the arrows move the focused item,
  Enter runs it" fails alone at the base tip `63b07a90` too (4 of 5 runs,
  `expect(editor.isFocused).toBe(true)` after Enter on Italic): the
  focus comes back to the note a frame later in Firefox; pre-existing,
  not presence-selection's.
- (fixed: a0a718aa, Link and Comment take `ui/icons`' glyphs; ⌫ stays.)
  The selection menu's Link and Comment items use emoji for icons
  (`🔗`, `💬` in `selection-menu.ts`), and Clear formatting `⌫`: the
  rest of the editor's chrome uses its icon font or plain glyphs
  (Footnote took the slash command's `¹`).
- Agents stop their scenario runs with `pkill -f "scenarios/run.mjs"`,
  which matches every worktree's runner on the machine, not only their
  own: another stream's run (or the lead's) dies with it. Match the
  worktree's path or `--url` port instead.
- Scenarios that fail now and then, also when run alone (so not the
  suite's order or load): `fence-outside-share` in Chromium (2 of 4
  alone: "the host's line on the peer (not within 5000 ms)"),
  `acc2-e2-reload-timing-edit` in Firefox (2 of 4: the peer's words in
  item 2 not on the host within 5 s before the 8000 ms reload), and
  `acc3-first-keys-second-peer-comment` in Chromium (1 of 3: the
  newcomer's first words not at the end of item 2).
- (fixed: the note keeps an 8px inset from the row's right edge when
  nothing stands right of it; it ran to the window's edge at 1000px.)
- (palette stream) `VersionLog.head` of a hidden path (`.settings/…`)
  observes the file and stores a version of it in `.vault/` (checked:
  `history` has one entry), though `put` refuses such a path. The editor
  no longer asks (`keeps`), but `head` should return null for a path the
  log does not keep.
- A code file whose lines are short opens in a narrow code view (a
  three-line YAML file: the `.cm-editor` 193px wide in a 1360px window,
  a dotted line at its edge); a TypeScript file fills the width.
- Typing `settings/anch` into the palette from empty enters the settings
  mode at `setting` (the intent's auto-entry) and the rest lands after
  `settings/`, giving `settings/s/anch`. A pasted `settings/anch` is fine.
- Playwright's Firefox delivers Ctrl+Shift+P to the page, so no automated
  run shows the private window Firefox opens for a person; the alternate
  default is checked by user agent, not by the browser refusing the key.
- In Firefox (`vitest.firefox.config.ts`), `shortcuts.test.ts`'s panels
  case (`editor.isFocused` after Escape from the file tree) and
  `toolbar.test.ts`'s commands case (`editor.isFocused` after a click)
  fail at times, before and after the palette work: focus timing.
- `demo/sharing.test.ts`'s `palette()` presses Ctrl+Shift+P, so in
  Firefox it would need ⌥⌘P (`reservingBrowser()`); the demo's sharing
  note (`example.ts`) says "the palette (⇧⌘P)" for every browser.
- The editor's palette rows do not cut a long label: "Create new file
  "<a share link>"" wraps over five lines under the "Open share link"
  prompt (`.ezco-mde-toolbar .cm-search-result-label` has no ellipsis,
  though the README says every row is one line).
- The settings file's completion list shows a small empty box to its
  right (an info panel with nothing in it, from the schema completion's
  `info`).
- An arrow key in the toolbar's list scrolls the selected row into view
  (`scrollIntoView`), and when that scrolls the page, the row brought
  under a resting pointer takes the selection back on `mouseenter`: the
  arrow seems to do nothing. Seen in a test whose list sat at the
  viewport's bottom; `highlightSelection`'s comment says toggling a class
  avoids the hover snap, which the scroll brings back.
- A share link typed by hand is offered as the prompt only at the first
  keystroke that makes it parse (`parseShareLink` accepts a link cut
  short, so that is long before it is whole); from then on it is "Open as
  share link" among the results.
- ⌘P with the caret in a code block prints (CodeMirror keeps the key, as
  before the palette work): the palette's keys are the note's, not the
  code's.
- The panel toggles (⌘⇧E, ⌘⇧L, ⌘⇧M, ⌘⌥B) are not `keys.*` settings yet;
  Firefox binds Ctrl+Shift+M (responsive design) and Ctrl+Shift+E
  (network tools) in its developer tools. TODO if readers ask.

- At 1000px the demo's note column runs to the window's right edge with
  no padding: code windows, embed cards and the PDF frame touch it.
- The browser's PDF viewer names a vault PDF by its URL in its toolbar
  (`pdf;base64,J…` for the `data:` URL, a uuid for a blob). Cosmetic.
- A loaded player keeps its accent focus ring after a mouse press when
  the focus is moved to it by script (`:focus-visible` heuristics);
  only seen with synthetic clicks.
- `![](https://example.com/page)` (a non-image URL in image syntax) is
  still an `<img>` that fails: a quiet link card would be kinder.
- (fixed, `hard-break.ts`: a line break keeps its form, a plain newline,
  trailing spaces or `\`; a plain newline in a paragraph used to come
  back as `\` + newline too, on every note with soft-wrapped prose.)
- Link previews (stream E) draw their own card between blocks with their
  own own-line rule; rich-embeds' `addOwnLineCase` is the shared seam
  (one rule, no provider URL with both cards, kept across edits above).

- A fold's head is cut to one line, but the caret can still be moved onto
  a hidden second line of it (End, or typing past the wrap); nothing opens
  the fold then. Code editors have the same edge, but a "caret on a cut
  line opens the fold" rule would be kinder.
- Folding an image or embed block clamps it to one line height (a strip).
  Rare; a summary line for non-text heads would be better.
- A callout's block menu offers seven kinds and "Other kind…"; the full
  thirteen would make the menu too tall. If menus gain scrolling or
  submenus, list them all.
- The demo's `editor.commands.setContent` scrolls `.mac-body` to the
  bottom (pre-existing); screenshot snippets reset `scrollTop`.
- The code-block window chrome has no switch: a host that wants plain
  blocks (the code host, say, already keeps its gutter layout) has only
  CSS to turn it off. A `codeblock: { chrome: 'window' | 'plain' }` option
  would be the honest way. TODO.
- The resting file icon in the editor's own toolbar (⌘P) is coloured by
  the file type (Seti's blue for Markdown): loud in a muted title bar.
  Unset `.ezco-mde-toolbar .cm-toolbar-state-icon { color }` if it grates.
- Tests that open a menu at the page's top left should park the pointer
  first (`context-menu.test.ts` does): rows take focus on `mouseenter`,
  and a pointer left there by an earlier test moves the selection under
  the arrow keys.
- The tab strip reveals the active tab twice after a refresh (a frame
  later and 80ms later), because the field grows after the first pass
  (its name arrives, the close button lays out) and a resize observer on
  it did not reliably fire within the same turn. A single well-timed
  trigger would be better.

- The gutter and its block menu (`block-actions.ts`, `resolveActiveBlock`)
  know top-level blocks only: for a fence inside a list item the glyph,
  Fold, Comment and Delete are the list's. A nested group folds through
  `foldBlock(pos)` and its own tab bar, not from the gutter.
- The serializer normalises a list item's continuation indent to the
  marker's width (`1. ` is three spaces): a note indented with four
  spaces under `1.` is written back with three. Lists "round-trip as
  written" for their markers; not for that indent.

- Documents the editor does not write back as read, each an `it.fails`
  in `src/lib/editor/corpus-known-failures.test.ts` (the live-mode corpus
  avoids them), with causes where known:
  - (fixed in `table.ts`: a table's alignment row, its cells' padding and
    a `| - |` delimiter are kept; rows keep the line they were read from.
    A row's cell escaped on write (`| - |` as a body cell, `\-`) still
    rewrites that row.)
  - (fixed: a fence with no info string stays plain; its language
    defaults to `''`. Such a block now shows as plain text, not
    Markdown, and Escape in its field gives it up when it is empty, as
    for a typed one.)
  - (A plain fence's field shows a muted `text` placeholder, its hidden
    tab `text`; neither is written.) A fence loaded empty still takes the
    focus into its toolbar on load (`wasCreatedEmpty` is any empty block
    at node-view creation); `fromNote` could gate that too.
  - Not in the rt-fixes slice, still `it.fails`: a leading blank line
    (whitespace outside any block: no node to keep it on), an empty
    item `2. ` written with an NBSP (dropping it would rewrite notes
    the editor saved with one), `~~~` fences, extra cells in a row, and
    `getMarkdown`'s final newline (the file keeps it).
  - (fixed upstream by afe1e9c: a bare URL is now written bare; the case
    is a plain test.)
  - (fixed: two adjacent bullet or task lists of different markers keep
    the blank lines read between them, one when made in the editor.)
  - (fixed: a divider keeps its markup, `***`, `___`, `- - -`, in the
    note's editor; `minimalSetup` keeps StarterKit's divider and still
    writes `---`. A divider typed as `***` is still written `---`.)
  - (fixed, `blockquote.ts`: a quote read right under a paragraph's line
    is written there again; only after a paragraph.)
  - a leading blank line is dropped; an empty numbered item `2. ` gains a
    non-breaking space (the demo's own note, `src/example.ts`, has both,
    and loses its cells' padding and a double blank line).
- (fixed: a blank line read as `&nbsp;` is written back as `&nbsp;`; one
  made in the editor is U+00A0, which the README now says.)
- A fence named by a file (```` ```src/app.ts ````) in an editor with no
  filesystem empties its body after mounting (the file is the source of
  truth, and there is none). Surprising in a test; maybe right.
- Live mode: every binding drops marks on inline leaves
  (`**[[bold link]]**` comes back `[[bold link]]`); under Loro the span
  mark's `attributes` come back with their keys sorted, so `span.ts`
  writes `{key=v k2=v}` as `{k2=v key=v}` (its "as written" check is
  order-sensitive). See docs/agent-2026-10-26/a-bakeoff.md.
- Automerge 3.5.0's `load` ignores the `author` option (only `init` and
  `clone` read it).
- `code-tabs.test.ts`'s "keeps the caret out of a hidden nested block"
  failed once under the whole suite's load (2026-10-27, the live-mode
  branch) and passes alone every time, like `region-fence.test.ts`'s
  file-search case.
- After a change to `vitest.config.ts` (or a cold `node_modules/.vite`),
  the first whole-suite run re-optimizes dependencies at its start and
  the terminal tests can fail with "Failed to fetch dynamically imported
  module … @xterm_xterm.js" (plus a `visible`, `settings` and
  `rich-embeds` case or two under the same load); a second run is green.
  `@xterm/xterm` and `@xterm/addon-fit` are now in `optimizeDeps.include`.

- Live mode (A5): the vault's auth log has a root per holder (a joiner's
  self-issued grant names `prev: null`), so "the auth head a change names"
  is not on the author's own chain and cannot be walked to judge it. The
  editor judges by "the verifier has the head and the author's grant", then
  by grant times; a joiner's grant naming the head it joined at would make
  the log one chain and the judgement causal.
- `replicate` keeps a session per accepted connection until its `done`
  resolves, which needs a `close` event a `MessagePort` does not send in
  Chromium: `joinShare`'s metadata connection stays among the sharer's
  sessions. The status line counts remotes instead.
- A joiner's live session waits for a peer whose session is live; a share
  whose sharer is not live leaves joiners read-only ("waiting for a peer").
- (m2 6g: suggestions are grouped by suggester, chain and touching
  range; two places are two suggestions.) A single change touching two
  places still shows as one span over both.
- A peer whose selection was never placed (the demo's peer after a
  share opened, its caret at the note's end after a list) is drawn on a
  line of its own under the list in the other's note.
- The live sidecar keeps a file per change and one per signature: with
  the flush rule (about a change a word) an hour of typing is ~7200 files.
  Packing a session's changes into one appended file would scale better.

- (progress shown: 431af0dd, in the title bar and codeblock's toolbar;
  the restore's speed is unchanged.) The demo takes over two minutes to open in Firefox the first time:
  the snapshot restore (`restoreSnapshot`, about 240 files) writes
  roughly 1.7 files a second into Firefox's OPFS through the store
  worker (139 s measured in Playwright's Firefox 155; Chromium takes a
  second or two). Each `writeBytes` opens, writes, flushes and closes a
  sync access handle; batching the restore (one handle per file is
  unavoidable, but the CBOR decode, the directory creation and the
  stamp could be done once, and the restore could run without awaiting
  each file) or showing progress would help Zen users. Later opens are
  quick (the stamp matches). Playwright's fresh profile pays it every
  launch: `/work/wt/ff-demo.mjs` keeps a persistent profile.
  (m3 harness: measured as this VM's disk, about 22 ms an fsync, times
  the syncs Firefox's OPFS makes per file opened: a profile on tmpfs
  opens the demo in 1.5 s. See `docs/agent-2026-10-26/m3-harness.md` §3.)
- (mission 2, stream chrome) In Firefox, `code-tabs.test.ts`'s two
  "keeps the caret out of hidden blocks" cases fail on the base too:
  ArrowUp from the paragraph after a group never gives the shown block's
  CodeMirror the focus. The maintainer's browser; not looked into.
- In Firefox, `layout.test.ts`'s spinner case fails when run with seven
  other files and passes with its own file alone: load-dependent timing.
- In Firefox, `visible.test.ts`'s link-preview case finds the card's ×
  at opacity 0 (its hover reveal does not take there); not this stream's.
- Typing ```` ```ts ```` and Enter never makes a `ts` block: the fence is
  made at the third backtick with its field focused, `ts` goes into the
  field, and Enter takes the first result, "Create new file" (Chromium:
  the field empties, the block stays unnamed) or nothing (Firefox, the
  demo's file search not ready). The language is only set by picking it.
- The demo's rail keeps its 220px at any width: at 480 the note is some
  160px wide. A rail that folds itself under a width would suit phones.
- `* outer` with a loose list nested in it (`  * inner`, a blank line,
  a fence) is written back with a blank line after `* outer`.
- "Failed to open file" was logged once in Firefox when the demo's note
  was replaced (`setContent`) while its code blocks were still opening
  their files; nothing visible came of it.

- (m4 tabs-splits) `code-tabs.test.ts`'s two caret cases ("keeps the caret
  out of hidden blocks", top level and nested) fail in Firefox
  (`vitest.firefox.config.ts`), alone too, on the base c99bc398 as on
  wip/tabs-splits: not traced.
- (m4 tabs-splits) A code file's `load` event (its code view's) comes after
  `persistence.options.filepath` has changed: anything following the
  open file by events lags the path a moment (the workspace's tab does).
- (m4 tabs-splits) The `keys.newTab`… settings show in every editor's
  settings mode, a workspace's or not (`schemaWithout` drops groups, not
  single keys).
- (m4 tabs-splits) eznote's App.css keeps the title-bar toolbar's rules
  (`.titlebar-toolbar`, `.mac-titlebar-search`), unused since its panes
  hold their own heads.
- (m4 files-collab) A file the live writer's person named in a fence's
  field is covered for the session only (`nameOwn`, share-paths.ts): after
  a reload, a fence naming it falls under 5b again (shown from disk,
  read-only, kept out of the note) unless the share's paths hold it.
- (m4 files-collab) Firefox vitest under the machine's load (four streams):
  `suggestions.test.ts` (End/↓ cases, a strict-mode double match) and
  `components.test.ts` "a table" failed once each and passed alone, as
  on the base tip.
- (m4 files-collab) A suggested fence next to the note's own group is drawn
  as a window of its own, not as a tab of that group: code-tabs counts
  nodes, and a suggested fence is a widget.
### Mission 4, stream finish (found on the way)

- (fixed: 94713a92) `testing.ts` read `editor.storage.linkPreview` for the preview cache;
  the storage is `linkPreviews`, so `previews` was always 0 and `idle`
  never waited for a preview fetch. Fixed (m4 finish); a scenario that
  idled past a fetch before may now wait for it.
- The scenario harness removes `ezco-demo-seeds` on every load, so a
  host's reload writes test.md again without the id live mode gave it:
  the note comes back as another live note (a new root), and its peers'
  copies no longer meet. A note whose front-matter id changes under a
  share starts a new live document; nothing says so.
- A joiner who opens a link while the host is away from that note (the
  host on another note) does not go live until the host is back: nobody
  holds the live document to give it (`join: true` waits for a peer). The
  host's away slot keeps the connection, but has no session to answer.
- A note covered by two shares (two scopes) is live with one of them (the
  current share); the other share's holders see it synced, not live.
- With two shares, Leave share leaves the one shown; another joined share
  stays open, its note left live (away), and is rejoined on reload.
- (item 1.) `critic5-first-click-other-made-twin` passed 15 runs of 15
  here (both browsers, alone and in its group), after failing once in
  Firefox on the merge's first `--grep critic5`. Ruled out: the host's
  Shift+Home and retyping in a task line alone
  (`finish-twin-host-shift-home-alone`), and the joiner's press itself
  (`finish-twin-concurrent-none` passes like `-press`). Not traced
  further; timing-dependent (it failed at 8 s a run, passes at 13 s under
  load). The gate run then reproduced it with `finish-twin-concurrent-press`
  (Firefox) while `-none` passed: the replayed press is needed. Both
  cases `open`. (m5 suggest: traced and fixed. The press was carried to
  task B rightly; Automerge's `updateBlock` puts a new marker for B, and
  the host's words typed at the end of A, concurrently, were ordered
  after it by op id: index-map.ts `updateMarker` writes the attribute
  into the marker's own map. The markers are lifted.)
- A peer's own-line URL now waits live mode's `maxWait` (2 s) before its
  preview is asked for (the receiving side's debounce): its card comes
  that much later. The typing side still asks for its own half-typed
  URLs when it pauses mid-URL (`finish-preview-typed-live-*` logs them).
- (fix round.) A second share's peer once never went live under load
  (`finish-two-shares-wire-edit`, Chromium: the host's words by sync, 0
  live envelopes, people [] for ~40 s); not reproduced alone. Candidate
  fixed: live mode synced and dialled the current share's holders, not
  its session's own. If it is seen again, look at the host's `take` for
  an unknown holder (bye, then a sync of the session's share).
- (fix round.) `idle` waits for test.md's real ogp.me preview on a host
  that opens test.md: the gate depends on this machine's proxy for up to
  8 s. Not changed (a choice for the lead).
- (fix round 2.) Once, after the host's reload with two shares open, the
  host's words typed at the end of test.md's first paragraph (click its
  last line, End, type) landed at the paragraph's start on both sides, the
  host's caret drawn at the end (`accept-fn-two-shares-asked`, Chromium;
  not reproduced in 4 runs by the pass). Suspect the caret read before
  End after the reload's live start (the toolbar and plugin views rebuilt).
- (m4 self-reference) A fence pasted as plain text at the end of a
  paragraph (```` ```a.md\nbody\n``` ```` with the caret after text) loses
  its fence: the slice is opened into the paragraph, and the code's lines
  join the paragraph's text. Pasted on an empty line it is a fence.
- (m4 self-reference) `pasteIntoNote` (scenarios/lib.mjs) waits for the
  doc's size to change: a paste that replaces an empty paragraph with an
  empty block of the same size (a self-fence, emptied) never "arrives".
  The self-reference matrix waits on the Markdown instead.
- (m4 self-reference, not checked) A *suggested* self-fence (a
  commenter's, live) is drawn by its widget (`live/suggested-code.ts`),
  which knows nothing of self-fences: it would show the suggested body
  (empty), not the note. Accepted, it is a self-fence like any.
- (m4 self-reference fix round) A commenter's *empty* fence (pasted
  ```` ```any.md\n``` ````) is suggested as an empty block: the host sees
  a tinted empty row with ✓/×, no fence, and ✓ adds nothing. With a body
  it is a proposed fence as it should be. Open scenario:
  `sr-commenter-self-fence-is-no-proposed-file`.
- (m4 self-reference) Self-fences follow the note only through the title
  bar's Save as and Rename (`noteMoving`); the file tree's rename of the
  open note does not mark a move.
- (m4 self-reference acceptance) A fence started in a new empty list item
  (``` typed there) gets an empty paragraph before it in the item.
- (m4 self-reference acceptance) Ctrl+A in a code window, then the focus
  moved out: the window's selection stays drawn at full strength, as if
  focused.
- (m4 self-reference, not checked) A note embedding itself as a note
  (`![[sharing]]` in `sharing.md`, extensions/embed.ts) is the other
  self-reference; the stream covered fences only.
- (m4 ci) `accept-idb.scenario.mjs` sets up `waitForEvent('filechooser')`
  before an action at two more places (lines ~191, ~346) without handling
  it, as its `download` helper did; the runner now survives the stray
  rejection, but those scenarios could handle their waits as `download`
  does.
- (m4 ci) This VM's `/etc/set-environment` exports `CHROMIUM_BIN` (nixpkgs'
  Chromium 151, which the dev shell's alsa breaks: GLIBC_2.43) to every
  login shell: a command run without its own `CHROMIUM_BIN` gets it, not
  Playwright's Chromium. And `dev` enters /work/mono's flake whatever the
  directory (`PROJECT_DIR=<worktree> dev ...` for a worktree's flake).
- (m4 ci) Chromium vitest from a clean checkout at `--maxWorkers 2` beside
  the scenario suite: `own-line-keys.test.ts` "The caret across a card
  under a URL on its own line" (2 cases) failed, passed alone.
- (m4 ci) `final2-join-and-rejoin-real-timing` (Firefox) failed in the
  whole suite and again in the rerun alone ("joined: one host caret on
  the peer (not within 8000 ms)", real timing), then passed alone: an
  intermittent that a single rerun does not absorb.

- (m4 peer-and-loading) A host's own page made with `t.newContext()` +
  `context.newPage()` is not watched by the runner: its page errors are
  not in the report's `console` (accept-peer-and-loading logs them itself).
- (m4 peer-and-loading) The demo page's header stays light in dark mode
  (only the windows follow the toggle); seen in the ?peer=3 shots.
- (m4 peer-and-loading) Without a toolbar, `showVaultProgress` draws
  nothing (the count is the test surface's alone): a corner line at the
  chrome's end would do (TODO in `vault-progress.ts`).

- (m4 peer-and-loading, acceptance) Several peers' carets at one spot
  (`?peer=3`, all at a note's start) stack their name labels over each
  other, unreadable (cosmetic; the presence widget places each alone).
- (m4 comments-2, read in the code, not tried) A resolved comment stays resolved while anyone's ✅
  stands (`resolved: mine.some(✅)` in comments.ts reads every
  identity's): Reopen toggles only the reader's own ✅, so a comment
  resolved by someone else cannot be reopened by the reader.
- (m4 comments-2) Headless Chromium here draws emoji as empty boxes (no
  emoji font on the machine): reactions in the shots look blank.
- (m4 comments-2) `shortcuts.test.ts` "⌘⇧E shows the file tree…" fails in
  Firefox alone (the tree's row does not take the focus); not comments'.
- (m4 comments-2 fix round 2) Under load in Firefox, the first press on
  a card's chevron right after resolving sometimes opens no menu (once
  per full matrix run; passes alone). The chevron acts on the press now;
  cause not found. Times are cut in nested bylines ("Sep 23, 1…").
- (m4 comments-2 fix round) A thread opened with ⌥↓ is not reachable by
  Tab from the note (the card is outside its tab order). At about 420 px
  of room the floating thread card is 64 px wide.

### Mission 4, stream load (found on the way)

- vitest `live.test.ts` "a reader's live note takes no typing…" fails
  alone in Chromium on the base tip `30a552ff` too (2/2; "ty" of "typed"
  lands in the reader's note: keys typed in the frame between the session
  ready and the hold's release, replayed into a note not editable?);
  passes inside the whole `live/` run sometimes. Not traced.
- `share.open` waits for the note only `joinTimeout` (2 s fast) and then
  opens the path whether it came or not; with the relay holding every
  message 1 s (`?relayDelay=1000`) the joiner's note stayed empty for 30 s
  (the share's sync is many round trips). Not traced.
- Firefox, vitest `live/` as one run: `boundary` (acc2-a-5b-edit),
  `components` (hidden-path fences) and `sync-plugin` (4 kitchen sinks
  under the gate) failed once each; each passes alone.

### Mission 5, stream history (found on the way)

- The demo's first save of `test.md` writes every named fence's file
  into its body (```` ```src/App.tsx ```` is seeded empty, and the
  save serializes the file's 5,600 words into the note): the note file
  grows by the files it names, and the history panel shows a person's
  first sentence as "Added 5613 words". Intended (a named fence's body
  is its file's text), but the seed should then carry the bodies, or the
  save should leave a body the file still matches alone.
- The plain demo (no sharing) does not give the editor `versions`: its
  saves go straight to the store, and the vault's log records a change
  only when it next looks (`head`). The history panel is given the log
  to read and records each save itself (`history: { versions }`,
  `recordSaves`); a host whose saves went through the log would not
  need that.
- `cm2-critic-nested-by-keyboard` (Chromium) fails now and then on
  `clickOn` of the card's author ("not attached to the DOM": the card
  drawn again under the click), with the history's save recording turned
  off too (1 of 2); passes alone 3 of 3.

- (history acceptance) A reload of the plain demo re-seeds test.md (the
  demo writes its seeds again when their stamp changed or the note is
  gone; the scenario harness clears the stamp on every load), and the
  history lists that write as "Restored the text after … Created the
  note": a true account of the file, the demo's re-seed, not the
  history's recording (which records the file as loaded, once).
- (history acceptance) On a reader's page, `openPalette` (lib.mjs) times
  out waiting for the note to take the focus after a click: a note this
  replica may not edit is not focusable. The palette's key would need to
  be taken from the document there, as the comment and history keys are.

- (history, after rebasing onto a1b62318) `history-accept-a-plain-bursts`
  fails in Firefox, 3 of 3, before the history is opened: the sentence
  `typeAtEnd` types into the last paragraph ("Try editing the content!")
  lands in the Comments paragraph above it ("A Plum … spring.comment is
  …") and the Backspaces then take "the content" out of the last one. The
  click at the last line's start, then End, puts the caret a line up in
  test.md since comments-3 (the commented passage and its tag on that
  paragraph); Chromium passes. Not the history's; the harness's
  `lastLineStartOf` or comments-3's line boxes.

### Mission 4, final pass (found on the way)

- The title bar's "Creating <name>…" row stays open over a new note
  after Create new file (click or Enter), while the note is typed in;
  it covers the note's first line (a drag there selects the row's text).
- Firefox: the slash menu's Code block icon `</>` wraps onto two lines.
- lib.mjs `suggestedTextOf` keeps another person's caret name drawn
  inside a suggestion (`.ezco-mde-presence`), so a suggested word can
  read split (`liony4zwgwFebxr2s`); accept-final-m4 strips it.
- A suggestion whose new text shares a suffix with what it replaces is
  drawn split on the host (the final pass's "last letter apart", 2 of
  17: random words ending in the same letter). `suggestionGroups`
  (live/workspace.ts) draws `changed(base, fork)`, a plain diff, which
  keeps the common suffix as the owner's text: `zebra…g` to `lion…g`
  draws `zebra…` struck, `lion…` inserted, the commenter's caret and
  the ✓/× there, then the owner's `g`. Drawing only: the host's
  Markdown, its file and the held change are right (asserted 15/15 per
  browser). A fix would widen the drawn range to the change's own ops
  (deleted and inserted elements), not the text diff. Open case:
  `final-m4-n-a1-commenter-dblclick-at-join-same-last`.

### Mission 5, stream chrome-2 (found on the way)

- The code view's autosave pause reads `autoSave()` when it fires: a
  choice being written (`pressed`) of `files.autosave: false` that is then
  refused leaves edits typed meanwhile unsaved, with nothing scheduled,
  while the dot says autosave on (filesystem.ts, the `decided().then`).
- (Fixed in the fix round: a choice whose merge into the unsaved view
  would not parse is refused before anything is written.)
- The critic's two-tab lost update: with the settings file open in tab A
  and a choice made in tab B (another editor), A's view does not take B's
  choice in, and A's next save writes it away. By reading, the base has it
  too: A learns of the file's change only through the vault's notice
  (`refresh`), whose merge this stream refactored without changing
  (`takenHunks`); not run on the base.
- A new note made by the title bar's field starts with front matter (an
  `id`), so a paste into it at the start lands after a hidden block: a
  scenario empties it first (Ctrl+A, Backspace).
- automatic.ts routes neither Tiptap's paste rules nor the link's
  autolink (an `appendTransaction`); redo after its undo has nothing to
  redo (the undo is outside the history); a peer's change between the
  undo and the key disarms it.
### Mission 5, final-pass fix doodle-follow (found on the way)

- A doodle's block built anew while a stroke is being drawn drops the
  stroke (the new sheet never saw the pen go down). The note's `refresh`
  now waits for the pen; live mode's start and stop (`rebuildFences`,
  live.ts) and any other whole-document set do not.
- storage's note merge (`mergeNoteDoodles`) knows a doodle fence at most
  three spaces in: one in a nested list item (deeper) is not recognised,
  so the note keeps its conflict copy there.

### Mission 5, stream tabs-2 (found on the way)

- A workspace keeps an editor per tab, each with its own rail, comment
  margin and settings subscription: memory grows with tabs (not measured
  past seven). A host restoring many tabs makes them lazily (on first
  show) already; nothing unloads a long-hidden tab's editor (TODO if it
  matters).
- The demo's `?tabs` title bar pads the top panes' heads by fixed widths
  (80px for the lights, the theme switch's 80px + 26px): a wider switch
  needs `--mac-toggle-width` set.
- `stripOf`-style scenario helpers that query a pane head's first
  `.cm-toolbar-panel` read a hidden tab's toolbar now: query
  `.ezco-mde-pane-bar:not([hidden])` (accept-tabs-splits updated).
- In Firefox, `tabs-2-no-flash-of-the-previous-title` once drew a frame
  between a tab's pointerdown and its click (the tab before, rightly):
  the case samples from the click.

### Mission 5, fix-reopen (found on the way)

- Firefox, on the tip (33a693de) without the fix too: `comments-3-6-spotlight`,
  `comments-3-acc-1n-links`, `comments-3-acc-4-menus` (its panel-card
  chevron neighbour), `comments-3-acc-7a-quote` and
  `comments-3-acc-7an-table` fail when run alone (spotlight ink
  `undefined`, the hover tint missing, a quote "Show more" missing).
- Resolve from a card's menu closes the card and the demo's note goes
  back to the top (the end grown for the card given back); opening the
  thread again slides the note ~600 ms in Firefox. Not looked into
  whether the jump is wanted.

### Mission 5, fix-scenarios (found on the way)

- A click on the hidden front matter's handle (the body's top-left corner,
  a Tab stop since chrome-2) opens it, and the keys typed right after went
  to the title bar's field (`accept-chrome-autosave-rounds` saw
  `accept-x.mdR` in the field), not into the front matter or the note.
- Firefox, the demo's test.md: a paragraph near the top (the body's ninth
  child) grows from one line to about 130 px a frame or two after a scroll
  to the note's end, so a box measured just after the scroll is stale
  (`history-accept-a-plain-bursts` typed into the Comments paragraph).
  lib.mjs's `typeAt` now waits for the line to stand still; the growth
  itself (a late-drawn block above the viewport, no scroll anchoring) is
  not looked into.
- `?tabs`: right after a file opens in a new tab, the workspace's group
  names the file while the tab's `path` is still null for a frame; the
  open's focus move to the file's code follows the path, not the group.

## codeblock

- (m4 peer-and-loading) `src/e2e/editor.spec.ts` fails 7 of its cases at
  the tip (94713a92) as well, with `CHROME_PATH=/work/bin/pw-chromium`
  (without it every e2e file fails: puppeteer looks for
  `/usr/bin/google-chrome`). The other e2e files pass.

- The light syntax palette lives in codeblock's VS Code theme
  (`themes/vscode.ts`), so it changes the standalone code editor too; the
  dark palette is untouched. A host wanting VS Code's light colours back
  overrides the `--cm-*` variables.
- The "compact" toolbar layout pads icons `1ch` on the left-aligned side;
  with the Propo icon font that gap is now a real `1ch` rather than a
  near-touch. Untested against any host.
- The front matter's resting line is reached by Tab only where the note
  does not take Tab (a list item indents instead); a key of its own
  (or ↑ only) may be wanted. ← at the body's start does not enter the
  YAML (the caret plugin sends an unasked caret back to the body).
- (fixed in the persistence layer, `filesystem.ts`: a note read with
  CRLF is written with CRLF, and one read ending with newlines ends with
  them again. `setContent`/`getMarkdown` stay LF without a final
  newline, so a host that reads and writes files itself still sees the
  old behaviour. Conflict copies are written LF. A file of lone `\r`
  endings is written LF.)

- (m4 tabs-splits) `pnpm test` runs the e2e files, which fail to launch
  (`/usr/bin/google-chrome` not found) on this machine: 4 files fail, the
  88 tests that run pass.
- (m4 ci) With `CHROME_PATH` set to `src/scripts/pw-chromium.sh`
  (Playwright's Chrome 153) the e2e files launch: three pass,
  `src/e2e/editor.spec.ts` fails 7 (alone too; "type content into a file
  and verify persistence": `expected '' to contain 'const x = 42;'`, the
  TypeScript and JavaScript highlighting/diagnostics cases). Untriaged:
  the test or the Chrome version. CI keeps the image's google-chrome.
- (m5 eznote-2) Firefox, markdown-editor `codeblock.test.ts`: three fail,
  on the base `a4b90929` too: the two m4 named and "writes a fence typed
  with ``` and no language as a plain one" (3 s, a timeout).
- (m5 eznote-2, fix round 2) Firefox, markdown-editor `code-tabs.test.ts`:
  the two "keeps the caret out of hidden blocks" cases (ArrowDown/Up
  through a group) fail with the base's `codeblock.ts` too; the same
  family as `codeblock.test.ts`'s ArrowDown case.
- (m5 eznote-2, fix round 2) After Undo of a deletion that spanned a
  fence, ProseMirror restores the deletion's selection (end of the
  paragraph to the end of the note): Firefox keeps it (the selection
  menu's ··· shows at its end), Chromium collapses it to its anchor. Why
  Chromium collapses it was not looked into.
- (m5 eznote-2) `@types/sharedworker` in codeblock's devDependencies is no
  longer used there (the TypeScript server is a dedicated Worker now).
- (m5 eznote-2) eznote: a note opened at launch whose only block is a
  ```` ```ts ```` fence starts the TypeScript worker with no click
  (`languageServer: 'focus'`), and the screenshot shows the caret in the
  fence's code: something gives the fence the focus at load. Not looked
  into; the m4 measurement (272 MiB, no worker) did not see it.

## terminal (stream C)

- `code-tabs.test.ts` logs "ResizeObserver loop completed with undelivered
  notifications" as an unhandled error (before the terminal work too);
  vitest still passes the file.
- Its "keeps the caret out of a hidden nested block" case failed once under
  the whole suite and passes alone: likely load-dependent timing.
- `activateCodeTab`'s focus frame ran after the editor was destroyed
  (`nodeDOM` of a null `docView`); guarded with `view.isDestroyed`.
- `wasCreatedEmpty` in codeblock.ts is true for any empty unnamed fence
  read from a file (```` ```ts\n``` ````), so loading such a note focuses
  that fence's toolbar and opens its dropdown.
- icanhaz-web's `terminal-demo.html` imported `openTerminal` from
  `wrpc.ts`, which does not export it (fixed in passing).
- eznote under Xvfb here needs `WEBKIT_DISABLE_DMABUF_RENDERER=1`,
  `WEBKIT_DISABLE_COMPOSITING_MODE=1`, `LIBGL_ALWAYS_SOFTWARE=1` and
  `__EGL_VENDOR_LIBRARY_FILENAMES` pointing at Mesa's `50_mesa.json`
  (else WebKit aborts on EGL), and `~/.config/user-dirs.dirs` naming
  `XDG_DOCUMENTS_DIR` (else `documentDir()` fails and the window stays
  blank, with nothing in the log).
- (Corrected.) The terminal's prompt showed literal `\[`/`\]`: not the
  environment but eznote's choice of shell. portable-pty's default program
  prefers `$SHELL`, which under `dev` is the Nix dev shell's bash, built
  without readline (no line editing, arrows printing `^[[A`). It now runs
  the passwd entry's shell (`getpwuid` through `nix`), `$SHELL` only as a
  fallback when `/etc/shells` lists it (here even the dev shell's bash is
  listed, so the list alone would not have caught it).
- (fixed: edb4e010, for eznote: pinned ~2.10.1; ezfilter and icanhaz-app
  still pin ^2.11.1, below.) `@tauri-apps/api` 2.11 against the `tauri` 2.10 crate: `tauri dev` warns
  of mismatched versions (the pin in Cargo.toml).
- The terminal's ANSI palette is xterm's default; its blue is dim on the
  dark surface.
- `front-matter.test.ts`'s "is a header until the caret goes in" case
  failed once under the whole suite (opacity 0.63, mid-transition, against
  < 0.6) and passes alone: the same load-dependent timing.
- Fence round-trip losses, for every fence (not the terminal's doing):
  words after the info string's first are dropped (```` ```terminal zsh ````
  → ```` ```terminal ````, ```` ```ts title ```` → ```` ```ts ````); an empty
  fence in a list item or a quote gains a blank line; `~~~` fences are
  written as ```` ``` ````.

## Link previews (stream E)

- Text inside an autolink used to be escaped on save (`<https://x/a_b>`
  became `<https://x/a\_b>`, a different address); fixed in `text.ts`,
  but notes saved before the fix may hold the escaped form.
- The demo's "Live Markdown output" panel keeps a light background in
  dark mode with light text: unreadable (see `shots/e-hidden-*-dark.png`).
- Playwright's Chromium here does not trust the sandbox's TLS-intercepting
  CA (Node does): anything a shot loads from the web fails unless the
  browser runs with `--ignore-certificate-errors` (a wrapper in `tmp/`).
- A card's image is fetched by the page/webview itself; a host-side image
  proxy (data URL in the preview) would make the host the only thing
  that talks to third parties.


## storage (a-sync stream)

- The CBOR decoder assigned map keys with `out[key] = …`, so a peer's
  `__proto__` key set the prototype. Fixed (defineProperty) since CBOR
  now crosses the network.
- `memoryVfs().writeBytes` needs the parent folder; `VersionLog.put` did
  not make it (now it does). Other stores may differ.
- `sync.summary` answers "nothing changed" with 16 child digests each way
  (~2.5 KB); a root digest first would be a few hundred bytes.
- Objects travel in 1 MiB chunks but are held whole in memory on both
  sides; big attachments want the blob slice.
- `conflictCopyPath` without an id (codeblock's use) now stamps UTC, not
  local time; its tests only match `(conflict, …)`.
- A version's `author` and `time` are outside its id: two replicas that
  make the same version hold one id with different authors, and whichever
  a third replica hears first is the one it keeps.
- `LogIndex` (sync/protocol.ts) hears only its own `VersionLog`'s
  changes, not another instance's over the same store.
- codeblock has no `typecheck` script, so its use of `VersionLog` is
  only checked by its tests.

- The editor's `vite.config.ts` and `vitest.config.ts` now pre-bundle the
  vault's `@noble/curves/ed25519` and `@noble/hashes`: without them Vite
  found the new dependency mid-run and reloaded the page, failing every
  suite still importing.
- Under load (several streams' suites at once) the editor's full run
  failed one keyboard test a time, a different one each run
  (`rich-embeds` "Pressing a card", `code-tabs` "keeps the caret out of
  hidden blocks"); each passes alone, and the third full run was green.

## vault (a-sync stream)

- `fileKeyStore` keeps a share's admin secret in the clear under
  `.vault/keys/`; a host key store (keychain, non-extractable WebCrypto)
  should replace it.
- A share replicates only the paths in its metadata, so a note a
  collaborator adds is not shared.
- `Vault.files.remove` now leaves a tombstone (the log's `remove`), so a
  removed file's versions stay on disk; nothing purges them yet.

## iroh-web (a4 stream)

- Chromium in the rig VM reads `HTTPS_PROXY` from the environment, and
  the proxy intercepts TLS with a CA Chromium does not trust, so every
  HTTPS and WSS request from a browser test fails with
  `ERR_CERT_AUTHORITY_INVALID`. iroh-web's relay tests need the proxy
  variables unset (the NIC reaches the relays directly).
- `dev` always enters `/work/mono`'s flake (`PROJECT_DIR`), so a
  `flake.nix` change in a worktree only applies with
  `PROJECT_DIR=<worktree> dev …`.
- `cargo check --workspace` cannot finish in a fresh target dir here:
  `cel-cxx-ffi` builds cel-cpp with Bazel, whose sandbox `execvp`s
  `/bin/bash` (missing on NixOS; `BAZEL_SH` did not help), and
  `wasm-test-component` / `witmproxy-plugin-noop` `include_bytes!` a
  `key.public` that is not checked in.
- The workspace lints deny `expect_used`, while AGENTS.md says to prefer
  `expect()` over `unwrap()`. The two contradict each other in every
  workspace crate.
- Vault device ids are base64url (`encodeKey`) and iroh ids are hex for
  the same Ed25519 key, so the vault needs a conversion to check a grant
  against `connection.remote`.
- The flake's `CC_wasm32_unknown_unknown`/`AR_wasm32_unknown_unknown`
  reference `llvmPackages.clang-unwrapped` and `bintools-unwrapped`, so
  both are now in every dev shell's closure (a download on a fresh
  machine), though not on `PATH`.

## Demo sharing (a6 stream)

- The demo opens `test.md` scrolled about 2900 px down (in a fresh
  browser, before this stream too): something scrolls the note on load.
- The demo's header (`.dev-title code`) is not themed: near-black on the
  dark page.
- The share dialog is wider than a half-page pane: beside the peer at
  1400 it overhangs the left window's edge.
- The peer's titlebar search sometimes shows no file name after a share is
  opened in it (the toolbar's filepath is not updated by `share.open`
  every time).
- (fixed: a05a7aba, the tints of the people present spread over the
  three pairs; a fourth person shares a pair.) Two writers' keys can hash to the same one of the six tint hues
  (`hueOf`): their text and carets are then indistinguishable.
- Live mode's `connectPeers` adds a link's non-`memory:` peer addresses
  to the set of keys it compares and connects by; with iroh those are
  `iroh:…` addresses mixed with device keys (harmless now, as a grant
  names the same peer by key, but the `<=` ordering is meaningless for
  them).
- A holder's transport address is in no grant or hello, so a peer known
  only by key may be unreachable on iroh (`deviceTransport` guesses its
  relay).
- The demo types `@joinezco/iroh-web` from a hand-kept local interface
  (`src/demo/iroh-web.d.ts`), which can drift from the package.
- The flake has no `wasm-bindgen-cli` (iroh-web's build needs 0.2.114,
  here from `~/.cargo/bin`), so no CI job can build `@joinezco/iroh-web`,
  with its wasm: its `build` emits the TypeScript only there, so nothing
  that uses iroh (eznote with iroh) can work from a CI build.

## Links stream (mission 2)

- In the demo in Firefox, the code blocks' file reads land seconds after
  the note shows, and each dispatches a transaction that sets the note's
  selection (`ezcoFileRead`, from the code block node view's
  `forwardUpdate`): the caret jumps (to 1406 in `test.md`) while the
  reader works elsewhere. Seen with the link popover open: the removal
  then acted on no link. Chromium's reads land before anyone types.
- Firefox runs of the suites (`vitest.firefox.config.ts`), failing before
  this stream and still: `rich-embeds` "Pressing a card" (3) and "Video,
  audio and PDFs" (the frames' `load` never seen), and every test that
  pastes through a synthetic `ClipboardEvent` (`link-menu`'s pasted URL,
  `image`'s two pasted images, `embed-command`'s two pasted snippets):
  Firefox drops the event's `clipboardData`. Files that move the focus
  fail together when run in parallel there; `--no-file-parallelism`.
- The `![…](url)` embed's paragraph shows a smaller ¶ in the gutter than
  its neighbours (an image-only paragraph's line box).
- The tests' `commands.writeFile` paths are relative to the project root
  (the markdown-editor directory), not the test file.
- `![A title *here*](url)` loses the emphasis markers in the alt on save
  (D's image alt is plain text).
- The Apple Music, Loom and Figma players were never pressed against the
  real services (their URLs and players are from the providers' docs;
  Spotify's was, through the proxy).
- An `<iframe src>` from the web ending in `.pdf` becomes `![](…)`, the
  PDF provider's card that opens a tab, never a frame (accepted).


## Worktrees (m2)

- `git stash` is one list for every worktree of the repo (`refs/stash`
  is shared): a `git stash pop` in one worktree can take another's
  entry. Happened once in the live stream (another stream's
  `selection-menu.test.ts` change, put back as a stash named for it).
  Streams should keep patches in their `tmp/` instead.

## Live mode (m2 review notes, deferred)

- A peer's caret is drawn one character short while both type in one
  paragraph (each side's unflushed text shifts the other's resolution by
  its mapping; seen by the reviewer, not fixed).
- Sidecar growth: two people typing for 10 s made 88 sidecar files (a
  change and a signature each, about a change a word each). Packing a
  session's changes into one appended file would scale better.
- After an accept, two overlapping suggestions by different suggesters can
  diff to an ambiguous span (the remaining one's range found against a
  note that now holds the accepted text): its bar names the right text,
  its strike may cover a character more or less.
- "One gate" for a share's reader or commenter is two: `share.mayWrite()`
  (fences, stand-ins, ids, the note's editability, the save dot) and live
  mode's `unsavable() === 'role'` (the note's own save). Both read the
  same share and role; one function would be tidier.
- A deterministic race test (holding a peer's port) was tried for an
  acceptance racing a rejection and did not settle; the test models it
  as a rejection heard first and an acceptance made before it, heard
  after.


## Harness (m3)

- `src/demo/sharing.test.ts` fails in Firefox (2 of 3): its `palette`
  helper presses Ctrl+Shift+P, which is Chromium's commands key (Firefox
  is Ctrl+Alt+P, `reservingBrowser`); the `window.demo` case then meets
  "share: not ready". Chromium passes.
- The demo under a dark system scheme in Firefox (Playwright's emulated
  `colorScheme: 'dark'`) renders light; Chromium renders dark. The page
  outside the window stays light in Firefox even with ☾ chosen.
- `src/typescript/markdown-editor/tmp/` was not gitignored (now is), and
  the demo's snapshot included it (now excluded): screenshots there grew
  `public/snapshot.bin` and Firefox's first restore.

## Links (m3)

- eznote's, codeblock's and icanhaz's dev servers and ezco-web's
  (`astro.config.mjs`) still send COEP `credentialless` (their configs; eznote's comment says
  "SharedArrayBuffer-backed features", but nothing in codeblock uses one):
  in WebKit (eznote on macOS) and Firefox a provider's frame is blocked
  there; the card now says so and opens a tab. Dropping the headers there
  as the demo did is the fix, if nothing needs isolation.
- Two arrow keys within one event loop turn (a fast key repeat, or
  `userEvent.keyboard('{ArrowDown}{ArrowDown}')`): the second reads the
  selection before the first's native move reached ProseMirror
  (`selectionchange` pending), so ↓↓ from above a URL line can skip its
  card. Flushing the DOM observer at keydown would fix it (internal API).
  The critic's case of it: Home then Backspace with no gap at the start
  of the line under a player joins the two URL lines in Chromium (5/5 at
  0 ms between the keys, 0/5 at 16 ms): Backspace reads the caret before
  Home's move arrived. A person does not press that fast.
- A preview card is drawn anew when its URL line's text changes (the
  retarget replaces the text node; the widget's key is the same): no
  refetch, but a loaded *player* whose line is edited reloads.
- A Playwright screenshot (page or element) takes the link preview's
  floating hover card away: it is there for 8 s under a resting pointer,
  gone right after the shot, so a scenario's picture never shows it
  (assert its presence before shooting). Cause not found (no mouseout,
  blur or scroll heard).
- The acceptance pass saw, in Firefox, the ¶ of the line under a loaded
  SoundCloud player stay ~120 px too high (m3-acceptance.md, 5). Not
  reproduced (short note, caret on that line, the card pressed; checked
  at +200 ms to +4 s): if seen again, the gutter's icon pass hears only
  the editable's resize, which a note shorter than its column does not
  have.
- The link popover after Apply keeps the link's text selected (as
  before); a second popover opens over it at once.
## Chrome (m3, found on the way)

- `config.unset('files.autosave', scope)` throws "Expected YAML
  collection at files" when the scope's file has no `files:` map
  (`Config.serialize` → `deleteIn`).
- The palette's settings mode by typing differs per engine: in Chromium
  `setting` typed enters it, so `settings/` typed key by key leaves
  `settings/s/` in the field; in Firefox `setting` does not enter it
  (the "Settings" row is offered), `settings/` does.
- The editor's keys (⌘P, ⇧⌘P/⌥⌘P) do nothing while the focus is in a
  file shown as code (`keysPlugin` is on ProseMirror's view; ⌘S works,
  it is caught on the root): the letters go into the file.
- A settings file emptied by an unset becomes `{}`, and choices written
  after are in flow style (`{ files: { autosave: false } }`).
- With autosave off, leaving a file shown as code with unsaved edits
  drops them (the code view is destroyed; `flushPendingSave` writes the
  code view only with autosave on). The note's prose behaves alike?
  Unchecked.
- Firefox: `shortcuts.test.ts` "Panels" fails at 8ac73c9 already
  (Escape out of the file tree leaves `editor.isFocused` false).
- Firefox: the selection menu's "Inline code" row is 45px tall, not 31
  (its `</>` glyph wraps in the 20px icon column).
- The callout's kind menu, after `/callout` Enter at the note's end in
  the `?peer` demo, opens over the note's heading, not at the caret.
- `?peer`: after joining, the peer's toolbar field shows no file name.
- ⌘S is caught on the editor's root (`saveKey`): with the focus on the
  indicators, now outside the root in the title bar, it does not save
  (the browser's Save Page may run).
- Firefox, at 822c6f4 already (checked by running the base's sources):
  `codeblock.test.ts` (3: the plain fence typed with ```, ArrowDown/Up
  through a block, copy/cut/paste in CodeMirror), `front-matter.test.ts`
  (opening by ↑/press/Tab), `selection-menu.test.ts` (the arrows, then
  Enter: the note not focused after) fail; Chromium passes them.
- (Acceptance F3, on the base 822c6f4 too, checked by running its
  sources.) Chromium, `test.md`: type a line after "This editor supports
  Markdown syntax." with autosave on, wait, reload; click the end of
  that line, Enter, type: the keys land in the *Virtual filesystem* code
  block's tab field (`src/App.tsxBeta line here`, its Save as/Rename
  dropdown open) and the page scrolls there. On every load that block's
  field takes the focus at about 0.5–1.5 s (`codeblock.ts`
  `setSelection` focusing `cm-toolbar-input` on the transaction after
  the click). Firefox: not seen. Probe `tmp/acc/steal2.mjs chromium on`
  (port in the file). The maintainer would hit this.
- Typing `settings` fast in the field gives `settings/s` (the mode is
  entered at `setting`, the rest is the filter).
- At rest the field's caret stands after the file name.
- In the settings mode, `open the` finds nothing (the row is "Open the
  settings file (…)", matched on "open settings file").
- The palette's keys do nothing in a file shown as code; only `>` typed
  in the field reaches the Commands there.
- `share` in the Commands ranks "Open a peer pane" first (the host's
  commands come before the editor's).
- Tab from the field leaves the dropdown open.
- Firefox on a disk profile: the first file search takes 12–15 s.
- The comments' "Open as file" reply depends on `persistence.loadFile`'s
  promise settling on the very tick the load does: a wrapper promise
  settling one tick later made the note's reload take the reply
  document's text (`comment-margin.test.ts` "drops a reply opened as a
  file"). `loadFile` returns the load's own promise again; the ordering
  dependency itself is not understood (a race in `comments.ts`'s
  `openForWriting`/`discardIfLeftEmpty`?).
- A page reload while saves are queued (seconds on a disk profile in
  Firefox) loses them: `pagehide` starts a flush but nothing waits.
- (Acceptance 2, G5; the lead accepts for now.) Once a peer joins, two
  small dots stand side by side: the presence's state dot and the save
  dot, told apart by colour only.
- (Acceptance 2, G6.) The peer's save dot offers "Save now" for a note
  held in memory; an avatar reads `-M` for a device key starting `-MKR`;
  the settings error text is technical (`Document with errors cannot be
  stringified`, the YAML parser's words); the peer's title bar is empty
  after joining (the live-boundary stream's).
- Firefox: `file-tree.test.ts` "shows nothing of itself until asked
  for, and goes away on Escape" fails at 822c6f4 too (checked by running
  its sources).
- Firefox on a disk profile is slow with OPFS (the first open, the
  title-bar search, saves): Firefox's bugs
  https://bugzilla.mozilla.org/show_bug.cgi?id=2072928 and
  https://bugzilla.mozilla.org/show_bug.cgi?id=2072923 (many fsyncs; this
  machine's disk is encrypted). Not ours to fix; disk timing gates no item.
- (Acceptance 3.) After Repair or a reload the editor's text and the
  settings file differ by a blank line while the dot says "Saved".
- (Acceptance 3.) With `global.yaml` open as code, the dot's switch
  writes `files.autosave` to the device file (the chrome's scope, as
  intended); nothing in the UI says which file a choice goes to.
- (Acceptance 3.) G5's two small dots, told apart by colour only.
- Each settings file now has a `.<name>.good.json` beside it (the values
  last read well, `Config.keepGood`), so a file found broken at load
  keeps them; one more file per settings file in `.settings/`.
## Live boundary (m3, deferred)

- Firefox, the demo driven by Playwright: the title-bar field's list
  showed no row at all for a typed path in some runs (`tmp/ffembed.mjs`,
  the plain demo, a fresh profile: Escape, a click on the field, ⌃A,
  `README.md` typed, no row after 3 s; `tmp/ffnav2.mjs` likewise on a
  reused profile), while the filesystem answered at once
  (`tmp/ffprobe.mjs`). And after `/embed` and a YouTube URL in `test.md`,
  a click on the `sharing.md` row had not opened it 5 s later; the view
  had scrolled to the `src/App.tsx` fence, whose field showed the search
  glyph. Not investigated (outside the live stream); the 5b scenario
  opens the file by `loadFile` there and says so. (A click at the note's
  top right after opening `test.md` once landed in that fence's field as
  its blocks loaded, renaming the fence to the typed URL: the scenario now
  clicks until the caret is in the paragraph.)
- A host's raw `editor.commands.setContent` on a live note is taken as
  an edit of the note and sent to its peers; only the filesystem's
  `loadFile`/`close` end the session first (`persistence.leaving`).
- `tmp/` under markdown-editor is not gitignored (it shows in `git
  status` as untracked in every worktree).
- A peer that never answers keeps a live connection while the host is
  away from the note (kept for the return); it is closed only by a
  `bye`, the share changing, or the editor going.
- `palette.test.ts` keeps its own `pasteInto`; `src/test/utils`'
  `pasteIntoField` is the same helper for other files (left apart to keep
  the chrome streams' file untouched).
- (Acceptance, recorded) Typing `settings` fast in the title bar leaves
  `settings/s/` (the settings mode entered on the word, the next keys
  taken as a path); known, unchanged.
- (Acceptance, recorded) "Change settings for" cycles from the scope the
  chrome starts on (`chromeScope`, "this device" in the demo), so its
  first press gives "this editor" (instance), not "everywhere". The
  settings stream's to decide.
- (Acceptance, recorded) A peer's caret's name tag stands above its line
  and covers the line above's text where they meet: design, unchanged.
- The scenario suite's host context writes the demo's seeds afresh on
  every load (`SEEDS_KEY` is per context), so a reload in a scenario
  starts the host's vault from the seeded `sharing.md`; the reopened share
  (the demo's kept share, `keepShare`) still has the shared copy.
- The demo keeps the share a tab made (sessionStorage) and reopens it on
  reload (`ShareStorage.reopen`); a joining tab (`?join`) keeps nothing:
  its vault is in memory.
- (Third acceptance pass, recorded) The peer's note shows an empty
  trailing paragraph after the list (`sharing.md` as joined); not traced.
- (Third acceptance pass, recorded) The status "synced with 1 peer · 1
  peer elsewhere in the share" reads like two people when it is one (the
  sync's count and the live note's); the wording to revisit.

## Focus (m3, found on the way)

- Chromium: a Playwright `mouse.click` with no hold (down and up in the
  same instant) right after the note loads leaves the selection where it
  was (no `selectionchange`; the base does the same); with an 80 ms hold
  it lands. `scenarios/focus.scenario.mjs` holds its clicks. Whether a
  quick real tap can hit it is unchecked.
- The scenario runner's init script clears the seed stamp on every load,
  so the demo writes its seeds again, and each write reloads `test.md`
  (eight times in its first second in Chromium); a click then is lost to
  the next reload. A reader meets it once, after a seeds change.
- The note still takes the focus on mount (`autofocus` passed through as
  `undefined`, documented in `index.ts`): after load the caret is at the
  note's start and typing goes there. The focus brief asked that nothing
  take the focus unless the host asks; left as designed, for the lead.

- In a panel of comments, the comment looked at (`focusComment`) loses
  `is-current` at once to the spy when another comment's text is nearer
  the reading line (`comment-margin.ts`: the active branch sets current,
  the same layout's `spy()` resets it; no `quietUntil`). Hidden while
  every load scrolled the note to its end; `comment-margin.test.ts`'s
  panel case now scrolls there itself, and an `it.fails` case at the
  note's top keeps the bug in the suite.
- (Acceptance of `focus`.) Chromium: `menu-label` and `commands-actions`
  fail alone when Ctrl+End and Enter are pressed 0 ms apart (the text
  lands at the note's start); 150 ms apart is fine. No person is that
  fast; the harness's keys could take a small delay in those steps if
  it recurs.
- (Rebase on a2fccc8.) `accept3-live-boundary.scenario.mjs`'s own `typeAt`
  clicked with no hold, then End: Chromium lost the click (the caret
  stayed), and `acc3-c-fence-live-*` passed only because a loaded note's
  caret was at its end, beside the last item. Now that it starts at the
  note's first text the fence was typed into the heading; the click is
  held 80 ms there. `acc3-b-1-comment` fails on a2fccc8 itself in both
  browsers (the peer's suggested new item shown as 3 items, not 4; the
  host draws no caret after the peer's arrows); not this stream's.
## Mission 3, live-components (incidental)

- Firefox, live: typing at the end of a code textblock's last line where
  a peer's caret widget stands (the front matter, after the peer typed
  there) puts the newline after the next characters typed
  (`k1: v1k2: v2`); with `live.presence` off it is right. The components
  suite skips "a front matter line" in Firefox for it. Presence (the
  widget) is the live-boundary stream's.
- A peer's caret is drawn at a stale place on the host in the demo (in the
  middle of item 3's text after the peer typed items 4 and 5 below it):
  `m3-live-components-5a-comment-2-items-suggested-host-*.png`.
- After joining (the `?peer` pane's dialog, and `?join&ws` by the title
  bar, both engines), the peer's first click in the note does not place
  the caret (it stays at the note's end); the second does. (final-fixes:
  the joiner's case was `keepCaret` asking for the same document size
  across the session's reading-in; it now maps the caret through an
  attribute-blind diff. Still to check: the host's case after a press on
  a suggestion's ✓, and whether the components scenarios still log
  "click 1 … did not place the caret".)
- Typing `- [ ] ` gives a task list written `* [ ]` (the marker typed is
  not kept), live or not.
- iroh-web had no worker or wasm in the mission-3 worktrees (no
  `wasm-bindgen` on the machine): `cargo install wasm-bindgen-cli
  --version 0.2.114 --locked --root <dir>` and the package's build with it
  on `PATH` fixed it in 35 s.
- `src/typescript/markdown-editor/tmp/` is not gitignored (it shows in
  `git status` in every worktree).
- The suggestions' controls can be drawn again while a suggester's later
  changes arrive (the group's tip moves); a press measured on the old
  ones misses. A person pressing while the other still types may need a
  second press.
- `live.test.ts`'s palette-driven cases fail in Firefox (the harness's
  `palette()` presses Ctrl+Shift+P, which Firefox reserves; ⌥⌘P there).
- A joiner sees the note (from the share's sync) before its live document
  has arrived, and keys typed then are dropped without a word (the editor
  is not editable until the session is ready): the scenario's edit run lost
  "Fourth item…" so once. A "joining…" state, or typing kept and merged.
- On the base (`83fd50c`, the editor's sources put back, no share, the
  demo's `test.md`, Chromium): a click in a paragraph, End, Enter, `/table`
  Enter, type "cell text"; then a click in another paragraph leaves the
  selection in the cell, and End and Shift+Home do nothing
  (`tmp/probe-table.mjs` in the live-components worktree: the selection
  stays `22918-22918` in "cell text" through all three). Not from the
  live-components changes (reproduced with them reverted); likely the same
  family as the first click after a join not placing the caret.
- `live/status.test.ts` "opens its detail on Enter…" failed once in
  Chromium in the full parallel run of live/ plus the shared surfaces
  (25 files, 2026-10-30 16:31: its `waitFor` at line 122 timed out) and
  passed 3/3 alone. A timing window under load; m8's no-fixed-sleeps
  stream should make it wait on state.
- Firefox's kept host profile carries the shared demo note between
  scenarios: live-boundary's `accept-hostile-*` leave their fences in
  it, and `accept2-hostile-settings` run right after timed out clicking
  its own fence. Scenarios on the Firefox host depend on order (m8's
  per-worker profile or fast seed should reset the note).

- (idb.) An enum setting's choices are labelled by `humanize` in config's
  `schema.ts`: `storage.backend` reads `Opfs` and `Indexeddb` in the
  toolbar's settings mode. Nothing lets a schema give an option a label
  of its own (`OPFS`, `IndexedDB`).
- (idb.) codeblock's own *Clear filesystem* (`panels/toolbar.ts`) deletes
  folders with `fs.unlink`, which every store refuses: the folders stay.
  `rmdir` (now optional on the contract) or storage's `clearVault` would
  do it.
- (idb.) The demo's share stores (`share-<device>-…` vaults, `storesBy`)
  are separate browser vaults: switching `storage.backend` leaves a kept
  share's store in the old store, and the reload looks for it in the new
  one. The switch recipe covers the `codeblock` vault only.
- (idb.) IndexedDB has no change notification across contexts: a second
  store instance of a vault in another context (a page without
  SharedWorker, a test opening `idbVfs` on its thread) does not hear the
  store worker's writes. A BroadcastChannel per vault could carry them.
- (idb.) The vault's Node suite cannot run in a browser (`vault.test.ts`
  and `search.test.ts` read their fixture with `node:fs`), so the vault
  over each browser store is held by `vault.browser.test.ts`, a smaller
  set. Splitting the fixture cases out would let the whole file run in
  both.
- (idb.) `pnpm add -D` in the vault (for its browser project) moved
  `tinyrainbow` 3.1.1 → 3.2.0 in the lockfile for vitest's browser
  packages.
- (idb, critique.) In IndexedDB a `stat`, and a write over a file (to
  keep its ctime), read the file's whole record, bytes included: 33-90 ms
  for a 20 MB attachment. A record of its own for a file's metadata would
  avoid it (the TODO in `idb.ts`).
- (idb, critique.) The demo's share stores (`storesBy(browserVfs, …)`)
  follow storage's preference, not `?storage=`: a page forced to one store
  keeps its shares in the other.
- (idb, critique.) An import into the OPFS cut short (the tab closed
  mid-way) leaves part of the archive, which the next import refuses as
  not empty; Clear vault first. IndexedDB lands a batch whole.
- (idb, critique.) eznote cannot use the vault commands yet: its
  `tauri-vfs.ts` has no `batch` (fine: `applyBatch` falls back) and no
  `rmdir` (Clear leaves the folders), and nothing there turns them on.
- (idb, acceptance.) Once, after an import, `sharing.md` held a stray
  line; not seen again. Most likely the pass's own keystrokes landing in
  a note opened late (the search's Enter racing the note's load), not the
  import (the archives compared equal).
- (fast-suite.) Storage: no barrier for "no file sync under way":
  `replication.idle()` never resolves while live (the heartbeat keeps an
  exchange due). A count of running exchanges would let a test assert a
  file did *not* reach a peer (TODO in `src/test/live/people.ts` `quiet`).
- (fast-suite.) Under load (4 scenario workers per engine on this 12-core
  VM) the typing peer's own note loses what it typed live (callout-fold,
  embed-in-list, task-d2, "the peer sees what it typed"), and menus open
  late. Not reproduced by slowing the typing peer's CPU alone (Chromium's
  throttling at 6x and 20x: the three components pass), so it needs the
  whole machine loaded: `--workers 4` reproduced it in each of two whole
  runs (tmp/scn-w4/report.json in the fast-suite worktree). The runner's
  default is 2 workers per engine meanwhile.
  (load: reproduced on two pages and fixed, m4-load.md: the toolbar's 2 s
  join window gave up on a slow host, and live mode's 6 s hold let keys go
  onto a note not editable yet. Menus opening late not looked at.)
- (live-fixes.) `acc3-caret-commenter-p2-item2` failed once in 44 runs
  (Firefox, two workers per engine): the two commenters never connected
  to each other (each "synced with 1 peer", the host only) and drew no
  caret of each other for over 10 s; the host drew both. Not reproduced
  in 36 runs after. The holder connect (`take` refusing a key whose grant
  has not synced, then `syncAll` and `connectPeers`) is where to look.
  The scenario's 24-29 s under load is its typing and the machine: alone
  it takes 16 s and each caret wait 1-670 ms (the 2-3 s waits the
  fast-suite measured are gone).
- (live-fixes.) `accept-c-live-callout-fold` and `accept-c-live-table`
  failed once each in Chromium in a whole components run (the peer's
  first keys after joining went elsewhere; the slash menu never opened),
  passing alone. Before the first-keys fix; not seen since.
- (live-fixes.) A live note's save goes on the version log's head only
  when the head is a live render (written by this replica, or by a key
  heard on a live connection that still counts: within the liveness
  window, or away on another file); any other head (an editor not live,
  a tool, a writer out of live mode, its `bye` heard or not) is kept first
  as `<name> (conflict <id>).md` and the notice says "written outside live
  mode… kept as". A writer whose page closed while live leaves its last
  render to be kept as such a copy at the next writer's save once it is
  out of the window: a copy of words the note holds anyway (noise, nothing
  lost).
- (live-fixes.) Live mode's widgets (a suggestion's drawn words, a peer's
  caret) are not-editable inline boxes, and Firefox's End can put the
  browser's caret inside one at a line's end; `typeBesideWidget` types
  printable keys at the editor's caret then, but Backspace, Delete and an
  IME's composition there are still the browser's.
- (live-fixes.) `fence-outside-share` (Firefox) fails 1-2 runs in 3-4
  alone, before this stream's changes too: the host types at the
  paragraph's end while the peer's last words are still arriving there,
  and the sentences come out interleaved on both sides (`Peer wrote  Host
  this zphh0.wrote this 3mqrj.`). Either the scenario's own race (two
  people at one spot at once; it could wait for the peer's words before
  the host types) or the host's caret mapped into the remote insertion.
- (live-fixes, critique 2.) The other transports' accept queues (the
  memory network's, iroh's) may hand out a connection closed before it is
  taken, as the demo's `ws.ts` did; live mode cannot tell a dead
  connection (the `Connection` contract has no `closed`). Only `ws.ts`
  was fixed.
- (live-fixes, critique 2.) Under fast timing, with a dead connection
  standing, the two sides opened and closed a new live connection every
  heartbeat (each closing the other's in `take`); not looked into once
  the dead line was gone.
- (live-fixes, critique 3.) In Chromium, with marks stored (Ctrl+B),
  ProseMirror's cursor wrapper puts the browser's caret back at the
  editor's at once when something moves it into a live widget (a script;
  Chromium's End does not): the next word lands whole at the editor's
  caret, not at the drawn words. Firefox's End lands in them, and
  `typeBesideWidget` takes both carets there.
- (live-fixes, critique 3.) `acc3-second-peer-comment` once (1 of ~19
  Chromium runs, the critic's) put peer 1's suggestion as a block above
  the title instead of at the end of item 3; 6/6 alone and 12/12 traced.
  Cause not found; a key typed at a stale selection beside a widget
  would give it (the `posAtDOM` change above removes that path).
- (live-fixes, critique 3.) `accept-focus-empty-fence-reload` failed 1 of
  6 alone in Chromium for the critic (backticks typed into the title,
  "javascript" in the field) and `fence-outside-share` 5 of 6, Chromium
  too: left to the fast-suite stream (nothing in this stream's diff
  explains them).
- (fixed: 94713a92, the receiving side waits live mode's `maxWait`; the
  typing side's own pauses mid-URL still fetch.) (live-fixes, critique 3.) Link previews are fetched for half-typed URLs
  while a peer types one live (`https://o`, `https://og`, `https://ogp.`
  in the dev server's log): the own-line rule takes an unlinked URL, so
  each change arriving mid-URL is a new own-line URL and a new fetch.
- (live-fixes, critique 3.) `live/components.test.ts` in Firefox, alone,
  fails 0-3 cases a run under load (load 3-22): "a fence named by a file",
  "a second fence as a tab", "a table (the slash menu's)" ("no second
  suggestion shown"), "Attacks on the sharer's vault…". Seen with the
  previous round's code too; not traced.
- (live-fixes, rebased on b150b0a8.) Two fast-suite entries went with
  their `open` markers: the press into the note after a comment card's
  click (`accept-focus-comment-card-then-click`) and the words lost when
  the host reloads at once or while a peer types (`acc3-reload-*`,
  `acc3-reload-through-*`) pass in both engines on this branch (the
  scroll-at-rest wait, the live save on renders, the widget-edge typing).
  Still `open`: `accept-c-suggest-link-preview-ogp` (a suggested own-line
  URL arriving in two changes gets no card; and this machine's DNS to
  ogp.me).

## Final fixes (m3, found on the way)

- At 720 px the document outline keeps its column beside the note and
  the title wraps to two lines (final pass, shot
  m3-final-10-narrow-dark-peer-firefox); the indicators are fine. The
  outline could fold away under a width, as the comments panel floats.
- A joiner's note read from the share's file differs from the live
  document in attributes the CRDT does not carry the same way: a link
  typed by the host has `form: null` in the live document and `inline`
  when read from the file; a task list after an ordered list has
  `gap: 1` from the file, null live; the live document ends with an
  empty paragraph the parsed note lacks. Harmless now (the kept caret
  and the held press ignore them) but a writer's save may write the
  forms differently from what the file had.
- A joiner's field names the shared note `sharing.md`, as its own vault's
  note of that name: nothing says which store it is in (the share's).
- Leaving a share keeps the share's store (pasting the link again joins
  at once from it); nothing ever removes a left share's store from the
  browser.
- `ShareStorage.close()` is called by `start()` (a new share), the
  editor's destroy and the peer pane's close alike; only `forget()` (Clear
  vault, Leave share) tells the host to drop the kept share. A joiner has
  "Leave share" now; the sharer has no "Stop sharing" command yet.
- (critic.) The host clearing its vault with a peer joined: the peer's
  status still says "synced with 1 peer · live · verified", and after
  the peer's reload "waiting for a peer · live": nothing says the share
  ended (the rejoin finds no one and stays waiting).
- (critic.) The joiner's input hold could outlast `live.ready` by the
  frames its release waits, and keys typed into the title-bar field then
  were kept for the note (once in Chromium "Stop editing live" typed into
  the palette became a heading in the shared note on both sides). Fixed
  the one-line way: the switch guard keeps no chrome-field key once a live
  session is ready (`liveReady` in filesystem.ts). The hold itself still
  outlasts ready by those frames.
- (critic.) `embed-keys.test.ts` "cut / copy (Ctrl+X, Ctrl+C) on the
  card…" fails now and then beside other files (the clipboard is the
  browser's, shared by parallel files: another file's copy lands between
  this one's copy and paste); 16/16 alone.
- The held press is replayed with synthetic events (mousedown, focus,
  mouseup, click): enough for every control in the note today; a
  control acting on `isTrusted` would not act.
- `warmPreview` hides a cold preview fetch from the ogp cases. The real
  bug under it: the dev server's `/__preview` answers `null` (200) when
  its 8 s timeout fires, and the demo's `linkPreview.fetch` turns a
  non-ok answer into `null` too, so the editor's cache takes a timeout for
  the page's "no preview" and keeps it a day (`cache.ts`: only a thrown
  fetch is a failure, retried after a minute). The route should answer an
  error on a timeout and the demo's fetch throw on it.
- A joiner that rejoins after a reload not live (it had stopped editing
  live) is shown on the host for a moment as here, `seen: null` (the
  host's heartbeat opens the holder's live channel; nothing answers):
  `critic-rejoin-after-stop-live` saw it once in the suite, and
  `final-leave-share-ws` (a peer that left, reloaded) 2 of 3 in Firefox
  alone before it waited; it clears within a few seconds. A person
  connected but never heard could be left out of `people`.
- (re-pass, final-fixes round 3.) `final2-leave-reload-rejoin-type` once
  (1 of 14, Chromium, under load) lost a sentence typed right after a
  second rejoin, after both sides had settled. Not traced.
- (round 3.) A joiner's title bar offers "Save as" and "Rename to" a name
  the share does not take ("README.md"): a rename moves the shared note
  in the share's log out of what the share carries. Only opening and
  creating such a note are refused now ("… is not shared with you").
- (round 3.) A fence named by a note the share does not take reads
  nothing on a joiner (`covers`, the `accept-hostile-*` cases); nothing
  says why there either.
- (round 3.) Keys typed into the title bar while the hold began with the
  focus already there ("Create new file") still go into the file opened:
  the re-pass asked that nothing typed into a chrome field ever reach the
  note; kept for that flow, recorded here.
- (round 3.) `rich-embeds.test.ts` in Firefox: 4 player cases fail ("loads
  nothing until a click…", "is reached and pressed from the keyboard…",
  "keeps a loaded player…", "plays a video and a track…"), the same on
  82de6a69 without this round's changes: the tests' COEP turns Firefox's
  players into cards (`playerBlockedHere`), which those cases do not
  expect. Chromium passes.
- (round 3.) On a joiner, Enter on a name the share does not hold makes a
  new empty note of that name in the share ("Create new file", a
  contributor's): it can share a name with a note of the host's vault
  that is not shared ("README.md"), with nothing saying they differ.
- (round 3.) `demo/sharing.test.ts` "shares from the left, opens the link
  in the peer, and both edit live" fails in Firefox about half the runs
  (a `waitFor` at 2.2 s), 3 of 4 on 82de6a69 itself: not this round's.

- (final-fixes round-3 critique) On a joiner, "Rename to <unshared name>" from the title bar does nothing and says nothing: the peer stays on its note, the field goes back, no status. It should not be offered on a joiner, or it should say why it did nothing. The suggestion ✓'s replay finds its button by selector and index; if the host accepted the same suggestion during the one-frame window between the ✓ being drawn and the hold's end, the replay could press the next suggestion's ✓ (theoretical, not reproduced).
- (round 5, replacing round 4's rule.) After Enter on a pasted share link
  the keys go where the focus is: while the title bar's field has it, the
  field's (dropped when it switches to the note's name); once the focus is
  in the note (the join puts it there by the first frame, or Tab or a
  click moves it), the note's, kept and typed once at the caret as a
  joiner's first keys are. Typing blind straight after Enter (before the
  note shows) stays out of the note; typing on at the first frame lands at
  the heading's start, where the join puts the caret.
- (round 4, verifier.) A joiner's "Create new file README.md" makes a
  README.md in the share without saying the host has one of its own
  (nothing is overwritten: the host's stays its own).
- (round 4.) A kept press is found again by the text of its block and its
  place among controls of its kind there: a change to that block itself
  (the host editing the task's text while the joiner clicks its box)
  still drops the press.
- (round 5.) A first press on one of several identical tasks (the same
  text), made while the host adds, splits or removes such a task before
  the joined note is read in, is dropped: which one was pressed cannot be
  told across the whole read-in (only changes after it map). A second
  press works; another task is never pressed. A press on a task the host
  types in is carried through the edit and pressed; one on a task the
  host deletes is dropped.
- (round 5.) A remote patch replaces a whole block for an attribute (a
  task ticked): the editor's caret in it is now carried across by
  `keptPosition`; anything else that keys on node identity there (a node
  view's own state, a widget) is still drawn afresh.
- (round 5.) `storage-switch-recipe` (Chromium) fails now and then on its
  own wait for the Commands mode (3 s, `scenarios/storage.scenario.mjs`
  `command`): 1 in the whole suite, then 8 of 9 alone; seen once in round
  3 too ("the row Export vault"). The wait could be on the toolbar's
  `answered` state rather than a 3 s bound. `final2-card-cut-paste`
  (Firefox) once in nine `--grep final` runs ("at the note's end"), 3/3
  alone.
- (round 6.) Keys held while a joined note starts are typed over the
  note's selection as it stands when the hold ends (a word double-clicked,
  a drag, Shift with a caret key while held), carried across the read-in
  by `keepCaret`; the press point (`heldClick`) is used only for a
  collapsed caret. Only Home, End, ← and → (with or without Shift) are
  kept as caret keys while held; ↑ ↓ and word moves are not.
- (round 6, open; m5 suggest: fixed, see the item 1 entry above.) `critic5-first-click-other-made-twin` passed in the
  first two `--grep critic` runs of the round and then failed every run
  in both browsers, alone too, and the same on the round's base
  (2279ead7): both sides end with ONE task, ticked, holding two
  paragraphs (`* [x] <u>` and `  Bravo <u>`) where tasks A and B should
  stand (A's text replaced by B's, B ticked). The host's edit (End of A,
  Shift+Home, then typing B's text over the selection) concurrent with
  the joiner's first press on B merges the two items. Not traced: whether
  the host's Shift+Home in a task line selects across the item boundary
  (the box's label), or the merge comes from the concurrent changes.


## eznote (m4 malleable, found on the way)

- `src-tauri/tauri.conf.json` has `"security": { "csp": null }`, and the
  main window's capability (`capabilities/default.json`) grants `fs:*` on
  `$DOCUMENT/eznote/**` and `terminal:default`: any script in the page's
  realm (an embed gone wrong, a future user mod) is a shell. Set a real
  CSP before user code of any kind runs there. (m4 eznote: a CSP is set,
  `script-src 'self' 'wasm-unsafe-eval'`, see m4-eznote.md; the
  capability's breadth stays.)

## eznote (m4 eznote, found on the way)

- ezfilter and icanhaz-app pin `@tauri-apps/api` ^2.11.1 against the
  workspace's tauri 2.10.3, the mismatch that made eznote's `tauri build`
  refuse to run (eznote now pins ~2.10.1); their release builds will
  refuse too.
- Once a ```` ```ts ```` fence is focused in a vault holding a
  `tsconfig.json` (the demo's own content), the TypeScript server loads
  that configured project, every file of it: 316 MiB PSS against 103 for
  a lone fence. A stand-in would do with an inferred project (codeblock,
  `lsps/typescript.ts`; volar has no hook for it, the fs could hide
  `tsconfig.json` from a stand-in's server).
- eznote's ```` ```ts ```` fences draw diagnostics under `console` and
  `toFixed`: eznote passes no `codeblock.typescript.resolveLib`, so the
  server has no lib files.
- The main web process keeps about 17 MiB per distinct note visited
  (247 -> 367 MiB PSS over seven notes, flat on the next two rounds):
  a high-water mark, not a leak per navigation; not chased.
- The AppImage bundle cannot be made on NixOS (the bundler copies
  `/usr/bin/xdg-open`); deb and rpm can.
- On Windows the release binary has no console (`windows_subsystem`), so
  the CLI's refusals print nowhere; it wants `AttachConsole` (a TODO).
- On Linux the single-instance hand-over needs a D-Bus session bus;
  without one, every launch is its own app (two windows on one vault).

## Licensing (m4, found on the way)

- Root `tmp/` is not in `.gitignore`, though AGENTS.md says to put
  intermediate files there: anything written there shows as untracked.
- cargo-deny is not in the dev shell, so `just`'s `cargo deny check`
  cannot run here.
- Before m4, `cargo deny check` could not have passed: witmproxy was
  AGPL-3.0-only and `AGPL-3.0-only` was not allowed for workspace crates.
- The tauri crates (`eznote`, `ezfilter`) still have the template's
  `authors = ["you"]`.
- Typecheck outside the editor depends on build state: `icanhaz/web`
  and `contact-form-worker` need `markdown-editor`'s / `shared`'s `dist`,
  `iroh-web` needs `wasm-bindgen` 0.2.114 (not in the dev shell).
- `ezfilter/public/fonts/Amanojaku.otf` (tkzgraphic, 2025) carries no
  licence anywhere; see m4-licensing.md.
## Rust dependencies (m4 deps, found on the way)

- `cel-cxx-ffi`'s build script skips its Bazel build when
  `CEL_CXX_FFI_SKIP_BUILD` is set (and by itself under clippy), so
  `CEL_CXX_FFI_SKIP_BUILD=1 cargo check --workspace --all-targets` and
  `cargo clippy --workspace` do work here; only linking (tests,
  binaries) of what reaches `cel-cxx` cannot. The notes above that say
  the workspace cannot be checked predate this.
- The repository root's `tmp/` is not gitignored (only the packages'
  are), though AGENTS.md says to use `tmp/` for intermediate files.
- The lockfile carries `wasip3` -> `wit-bindgen` 0.51 -> `wit-parser`
  0.244 for `getrandom` 0.4 on `wasm32-wasip3`, a target nothing here
  builds: it inflates lockfile counts, not builds.
- witmproxy's `Cargo.toml` comment "# HTTP client for plugins" sits above
  `reqwest`, which serves the CLI, the updater and tenant resolution,
  not plugins.
## Comments (m4, found on the way)

- Reactions (and so a ✅'s resolution) never cross a share: they live in
  `.vault/state/<identity>/reactions.jsonl`, a hidden path the share's
  policy refuses. A joiner's reactions stay in its copy of the share
  (`.vault/joined/state/`). Needs a decision in the vault (a replicated,
  per-identity reactions file under the comment folder, or a hidden path
  the policy admits for `comment` grants).
- A share's `paths` are fixed at creation: an attachment added to the
  note after it was shared (a new `![[image.png]]`) is not covered and
  never replicates; only the comment folder grows (it is a prefix).
- In a read-only note (a reader's share copy, not live) the selection
  menu's button is drawn but covered: the note's subtree takes the
  pointer (Playwright: "ezco-mde-body intercepts pointer events").
- `codeblock.test.ts` fails three cases in Firefox on the base commit
  too (c99bc398): the plain-fence, ArrowDown-out and copy/cut cases.
- Every demo joiner writes comments as `guest` (App.tsx), and comment
  files are named by handle and minute: two joiners in one minute make a
  conflict copy whose name `authorOf` cannot parse.
- The `comment` role may write any path under `comments/`, others'
  comment files included (share policy, predates m4).
- An orphaned comment's card, opened while the deleted words' selection
  stands, floats over the paragraph's text.
- (m4 lead, after the comments landing.) `accept-cm-2-reply-markdown-react-keys`
  in Firefox fails about 1 run in 6 alone ("0 assertions, error": the
  scenario throws, a wait running out) and passes the rest; 46/46 twice
  on the stream's own server. An intermittent in the new comments
  matrix, not traced.
- (fixed: 4bcc313c, an `unhandledRejection` handler charges the scenario
  of the moment.) (m4 lead.) The scenario runner died whole on an unhandled rejection
  from `accept-idb.scenario.mjs`'s `download()` ("waiting for event
  'download'" ran out after the scenario had ended, Firefox) during a
  whole-suite run on the gate server: 26 scenarios in, the process
  exited 1 and every other scenario was "not run". A rejection escaping
  `runOne` should fail that scenario only; the runner needs an
  `unhandledRejection` handler that charges the scenario of the moment.

## Comments (m5 comments-3, found on the way)

- Anyone who may write comments is offered Edit and Delete on anyone's
  comment or reply (the menu's condition is `author`, and `change` in
  comments.ts checks no authorship); only the vault/share policy limits it.
- `selectWord` (accept-comments.scenario.mjs) now and then double-clicks
  and selects nothing under load ("the double click selected \"\""); the
  comments-3 matrix drags instead.
- After posting a comment from a drag selection the selection stays drawn
  over the commented words (blue over amber) until the next click.

## Text and chrome (m4, found on the way)

- macOS's own smart dashes in a WebKit view (eznote, Safari) are not
  verifiable on this Linux VM: with `typography.emDash` off the editor
  refuses a `beforeinput` substitution of `--` by `—` and marks inline code
  `autocorrect="off"`, but whether WKWebView sends that substitution as
  `insertReplacementText` (and honours `autocorrect` for smart dashes) is
  unchecked. Check on a Mac.
- A player held as an image (`![](url)`) has no pointer way back to its
  card now the bar is gone (no × on it: the × is an own-line URL's);
  Escape on the focused player, or Backspace on the selected block, are
  the ways. A × there would need a "marked plain" form for `![](url)`.
- The reader's style sheet cannot reach the menus and popovers (tippy
  roots on `document.body`, outside the editor's root): a scope for them
  (their roots carry no editor mark) is open.
- The file tree's own Delete asks in its row ("Delete x? Enter / Esc"),
  not in the toolbar's list: the toolbar's questions moved to rows
  (mission 4), the tree's did not (not a toolbar; its row is wide enough).
- `file-tree.test.ts` "shows nothing of itself until asked for, and goes
  away on Escape" fails in Firefox on the base too (`editor.isFocused`
  read at once after Escape; Tiptap's focus lands a frame later).
- The link popover flips above a link whose own-line card is under it
  and stands over the card above (embeds.md's CodePen line): it covers
  the Bandcamp card's text. Not this stream's; placement as before.
- `selection-menu.test.ts` in Firefox fails one or two focus cases a run
  (lines 117, 162, 276: `editor.isFocused`), a different one each run,
  the same on the base 4838f29a.
- (acceptance pass, text-and-chrome) The title bar's results list a
  `.crswap` file (Chromium's temporary file of a write to the OPFS, seen
  between a save's start and end): the search should leave such files
  out.
- (acceptance pass, text-and-chrome) Enter at the end of a heading whose
  title ends in inline code carries the `code` mark into the new
  paragraph (the mark is inclusive): the new line types code.
- (mission 6, modes) A fresh worktree has no `src/rust/wrpc` or
  `src/rust/conf-rs` checked out (submodules not initialised); a
  `git submodule update --init` against `/work/mono`'s copies fixes it.
- (modes) cel-cxx-ffi's build script downloads Bazel from GitHub into
  each new `OUT_DIR` and fails here (the download ignores the proxy);
  copying an existing `out/cel/bazel` into the new hash's `out/cel/`
  works. A different `-p` selection is a different hash, so this recurs.
- (modes) `make -C src/rust/witmproxy-plugin-noop` (and the other plugin
  Makefiles) fails with status 127 under `dev` here; the tests build and
  sign the plugins themselves, so only check-witmproxy.sh's `make` lines
  are affected.
- (modes) `src/apps/icanhaz/scripts/build-wasm.sh` rewrites the committed
  fixture `.wasm` files with different bytes on this machine (same
  sources): the fixtures are not reproducible across toolchains.
- (modes) The daemon's components store is writable by any local client
  as `local` (the install gate exempts it): a hostile local process can put
  code in an embedded or child daemon's store. Same as `icanhazd` today.
- (modes) An embedded daemon finds the shipped capability components in
  the source tree (`CARGO_MANIFEST_DIR`), as `icanhazd` does: an installed
  `witm --features embedded` without the tree fails to start the daemon.
- (modes) WebTransport sessions' tasks are still detached `tokio::spawn`s:
  a daemon that stops leaves open WebTransport sessions running until
  their peers go (the WebSocket and in-memory paths are now owned).
- (modes) `--features embedded` turns on `jsonwebtoken/aws_lc_rs` (through
  `oci-client`'s `rustls-tls`) beside witmproxy's `rust_crypto`; with both,
  jsonwebtoken panicked on every sign/verify. witmproxy now installs the
  rust_crypto provider before first use (web/auth.rs). Worth
  trimming oci-client's features in icanhaz-host.
- (modes) With no `tracing` subscriber installed, `tracing`'s `log` feature
  evaluates every span's fields; wRPC's `Outgoing::poll_write` span
  formats its buffer in hex (`frame/conn/mod.rs:557`). Any icanhaz-client
  user without a subscriber pays ~15x on 64 KiB calls. Worth dropping that
  field upstream (vendored submodule).

## Mission 6 (icanhaz under witmproxy, 2026-11-13)

Found by the design critiques, existing before the mission (file:line as of b9051d97):

- `broker.narrow(token, true)` returns a token whose `state.*` counters
  start at zero: a `state.tokens` budget is reset by narrowing
  (`ezcap/src/membrane.rs`, `insert`). Fixed by the `grants` stream
  (budgets belong to a lineage).
- `GrantStore::admit` returns Ok for a grant with no membrane instance,
  and `restore` keeps a row whose environment is missing with
  `instance: None`: a scoped grant whose environment fails to load admits
  everything (`broker.rs` 1006, 896-910). Fixed by `grants`.
- Certified grants are persisted and unpersisted by detached tasks with
  no ordering: a revoke can lose the race with the write that preceded it
  and the row returns at restart (`broker.rs` 974, 985, 1460). Fixed by
  `grants` for every persisted grant.
- `configuration.configured(owner-prefix)` is gated only on the absence
  of an origin: any local process reads any declared configuration,
  secrets unmasked (`configuration_serve.rs` 155-160). Includes plugin
  settings and inference backend keys.
- `process` and `terminal` spawn children with the daemon's environment
  (`host/src/process.rs` 175-181, `terminal.rs` 94-98), which carries
  `ICANHAZ_ANTHROPIC_API_KEY` when backends are configured from it.
- `component_serve::flatten_val` binds some shapes wrongly for admission:
  `option<list<…>>` some binds as none, an empty list binds as bytes,
  tuples, flags and variant tags are unbound.
- NixOS has no `/bin/bash`; `cel-cxx` builds cel-cpp with Bazel, whose
  genrules need it and whose shell actions get an empty `PATH`. Worked
  around outside the repository (`BAZEL_SH`); the flake's dev shell could
  export it.
- `scripts/build-wasm.sh` rewrites the committed fixture artifacts
  (`host/fixtures/*.wasm`) with different bytes on this machine even when
  nothing changed (the base fails `build-wasm.sh --check` here): the
  guests' builds are not reproducible across toolchains or paths, so
  every run of `check-icanhaz.sh` leaves the tree dirty.

Found by the `grants` stream (daemon half):

- A fresh worktree has the Rust submodules (`src/rust/conf-rs`,
  `src/rust/wrpc`) uninitialised; cargo then fails to load the workspace.
  Initialised here from `/work/mono`'s checkouts without the network.
- `cargo test -p ezcap` (or `-p icanhaz-broker`) alone resolves another
  feature set for `cel-cxx-ffi`, whose build script then tries to download
  Bazel. Only `-p icanhaz-host -p icanhaz-broker -p ezcap` together (what
  `check-icanhaz.sh` runs) reuses the built cel-cpp.
- `build-wasm.sh` rewrites fixtures that vendor nothing that changed
  (`counter_demo.wasm`, `greeter.wasm`, `pipe.wasm`): the guest builds are
  not byte-reproducible across machines or toolchains, so every run dirties
  them (they were dirty in `/work/mono` before this stream started).
- Pairings and the hosts allowlist still persist through detached tasks
  (`Persist::save` → `spawn_persist`): the ordering race fixed for grant rows
  remains for them (a `forget` can lose to the `remember` before it).
- `AppSessions` is told when a socket closes; the applications registry's
  pending-`hello` table is not, and is only bounded (4,096).
- The consent surfaces return a lifetime whether or not the human chose one,
  so an application's grant cannot honour a chosen lifetime yet (always
  until revoked).
- The tray's `narrow_grant`/`check_grant_narrowing` and the applications
  list have Rust commands only; the window does not call them yet.
- ~~`adversarial_tests::log_flood_is_contained` failed once in the full
  witmproxy suite while another builder loaded the machine (it takes ~4 s
  alone against a 5 s event timeout) and passed on rerun: timing-sensitive.~~
  fixed (mission 7, item 8: `docs/agent-2026-11-13/load.md`).

Found by the `annotate` stream (daemon side):

- A novel WIT package with a separate `types` interface (the usual shape)
  makes a component import `<pkg>/types` (type-only), which
  `components::check_interfaces` refuses as "not a capability interface".
  `icanhaz capability new` scaffolds exactly that. Annotate works around it
  by exporting `types` from its world; the daemon then serves an empty
  router for `icanhaz:annotate/types@0.1.0` and tries to build it an
  admission environment. A type-only import grants nothing and could be
  allowed instead.
- This machine's egress is a TLS-inspecting proxy (`HTTPS_PROXY` and
  `SSL_CERT_FILE` are set). The daemon's inference client trusted the
  bundled webpki roots only, so every real-model call from it here failed
  with `UnknownIssuer` (fixed in this stream: native roots beside the
  bundled ones). `oci-client` shares that `reqwest`, so registry pulls get
  the native roots too now; its client is still built with
  `Client::builder().build()` inside oci-client, which errors if the native
  store holds certificates but none parse.
- Old shipped component hashes stay in the component store across upgrades
  and are still served as store components; a grant that named one
  explicitly keeps running the old code, with the hash (not the shipped
  name) as the owner of its state.
- A `component` request with no `provider` and no `via` is issued without
  the consent card naming which component will run (the default provider is
  resolved at call time).
- `cargo add` in a new workspace member bumped `serde_json` and `url` in the
  root `Cargo.lock` (pinned back with `cargo update --precise`); worth
  `--locked`-style care when adding members.
- A rubric version change deletes the previous version's rows only in the
  spaces of callers who call again: the `holder` rows of a principal that
  never returns stay until the quota or a later cleanup (none yet).

Found by the `inference` stream (daemon budgets):

- A clause narrowed locally onto a *proxy* inference grant (one held at
  another broker) is admitted but not reserved: the local counters advance
  only on the usage frames the issuer reports, so concurrent calls through
  the proxy can each pass that local clause. The issuer's own reservation
  bounds the total; the local narrowing does not (`inference.rs`,
  `complete_remote`).
- A failed write of the provider's day total (`Hold::persist`) is logged
  and dropped: the in-memory figure has it, but a restart the same day
  reads the store's figure short by it.
- The `echo` backend ignores `max-tokens`, so its reported output can
  exceed a reservation (settlement then charges more than was reserved).
  Harmless for tests; a real provider keeps to the bound.
- `gate-inference.admit` (`raw.rs`, `admit_under`) admits on an inference
  grant without a reservation and advances `state.calls`; the shipped
  inference component does not call it (only `validate`), but a component
  that called it before `providers.complete` would count each call twice.
- `host/src/lib.rs` has a doubled `#[cfg(test)]` before `mod remote_tests`.

Found by the `youtube` stream (feed layer):

- `REPORT.md` (capture) lost its backslashes in two places: desktop writes
  `&<>` as `&<>`, but the report read "as `&` `<` `>`"
  (and "`<` → `<`"). Fixed in the crate's copy only; the capture
  directory's original still has it.
- `REPORT.md` says the live watch-next continuation holds 20 video
  lockups; one of them is a playlist (`LOCKUP_CONTENT_TYPE_PLAYLIST`,
  "View full playlist"). Watch-next mixes collections in like search does.
- `MANIFEST.json` drops `contentType` (and snippets): a playlist lockup is
  only recognisable there by `content_id != video_id`.
- `capture.js` requires Playwright from an absolute path
  (`/work/mono/src/typescript/markdown-editor/node_modules/playwright`).
- Running the capture tools writes `__pycache__/` beside them (`-I` does
  not imply `-B`); git-ignored in the crate.
- `serde_json`'s `preserve_order` / `arbitrary_precision` are unsafe to
  enable in any one member: Cargo unifies them into every member of a
  workspace build, and witmproxy's CLI uses `#[serde(flatten)]`, which
  `arbitrary_precision` breaks for numbers. ytfilter avoids both (its
  parser keeps spans); worth a line wherever dependency rules live.
- noshorts's `.gitignore` lists `Cargo.lock`, which a workspace member
  never has.

Found by the hardening round (host review, 2026-11-14):

- cel-cxx exposes no AST: `cel_cxx_ffi::Ast` has only `IsChecked` and
  `GetReturnType`, though the FFI already binds cel-cpp's `Expr` for
  macro expanders. Deciding over cel-cpp's own parse would take a patched
  cel-cxx-ffi (a `root_expr()` accessor and an `Expr` to
  `cel_cxx::macros::Expr` conversion) and so a cel-cpp rebuild with Bazel.
  `ezcap::canon` is a parser of its own instead; the canonical text makes
  a differential harmless, but the second parser is still a thing to keep
  in step with the CEL grammar.
- Adding any dev-dependency to `ezcap` (tried: `quickcheck`, already in
  the lockfile) changes the feature resolution cel-cxx-ffi is
  fingerprinted under, and the next build tries to fetch Bazel from the
  network and fails. The property test uses a hand-rolled xorshift.
- `ezcap/tests/membrane.rs` is not run by `check-icanhaz.sh` (it runs
  `--lib` only); the membrane's integration tests and the new
  containment property test run only when asked for
  (`cargo test ... --test membrane`).
- The workspace denies `clippy::expect_used`; AGENTS.md prefers
  `expect()` over `unwrap()`. Item 10 of the review asks for `expect`.
- `Scope`'s fields are still `pub`: the canonical form is enforced at the
  entry points and by the membrane (which refuses non-canonical text), not
  by construction. Making `Scope` constructible only by parsing touches
  ~50 struct literals across icanhaz, witmproxy and the plugins.
- The profile's recogniser still tokenises canonical text (it does not
  read `\u` escapes, so such a conjunct renders raw); rendering straight
  from the `canon` AST would drop the second tokenizer.
- witmproxy's `ws://` mode now keeps plugin settings in witmproxy (as
  `child` already did): every daemon serves configuration to application
  sessions only, and witmproxy does not run the `applications` handshake on
  its socket yet. Both modes have a `TODO(grants stream)` for it.
- A `configuration` grant is a bearer token like every other: whoever holds
  it may use it from any transport, a peer included. Binding grants to the
  principal they were issued to would be a broker-wide change.
- `components.remove`/`publish`/`unpublish` stay open to anonymous local
  callers (the command line uses them); any local process can remove a
  component from the store.
- The tray shows a `configuration` request as a foreign kind (path
  `configuration`, its sentence), with nothing to edit; the window has no
  card of its own for it. No gate builds the tray crate (`src-tauri`); this
  round's edits to it were checked by hand with `cargo check -p
  icanhaz-app` (built together with the icanhaz crates). Its tests were not
  run.

Host review 2 (A1, A2), found while fixing:

- `ws://` mode with the tray down at start: the first call that connects
  registers (nothing pinned yet) under its own deadline (5 s for a settings
  poll). A call dropped while the human is deciding leaves the tray's prompt
  pending, and the next poll may raise another. Registering in a task of its
  own, with the consent deadline, would ask once.
- `applications.hello` for a name the daemon does not know answers
  `not-authorized` unsigned, so a client cannot tell "removed at the tray"
  from "another daemon at this address". witmproxy therefore never
  re-registers at a pinned address by itself (only once, after
  `--plugins-icanhaz-repin`). A signed refusal would let it.
- A daemon's `register` reply is not signed either: on first contact it is
  trust on first use by design, but the reply's identity is only checked by
  the `hello` that follows.
- `host/tests/configuration_daemon.rs` reads the ready line with
  `split_once(" identity=")` and takes everything before it as the URL: a
  daemon serving a Unix socket and a TCP port prints both endpoints there.
- On Windows a child has no Unix socket and listens on loopback TCP; its
  anonymous surface is reachable by every local account there (not built or
  tested on Windows).
- The tray crate (`src-tauri`) gained `ws_unix: None` in its `DaemonConfig`
  literal; no gate builds it (checked by hand with `cargo check -p
  icanhaz-app`; its tests were not run).

Found by the second hardening round (host re-review, 2026-11-14):

- The browser suite (`web/src/components.browser.test.ts`,
  `links.browser.test.ts`) lists held components from a page with
  `components.all`. Since C4 a page sees only published components, so
  those assertions need the component published first (or to check
  through the daemon's own listing). Not run here: it needs a browser.
- C5 (since fixed on `wip/visibility`; this note was the proposal): "anonymous local" is
  decided as "no origin and no peer key", not "loopback". A WebSocket
  listener bound to a non-loopback address (`ICANHAZ_WS_BIND=0.0.0.0:…`)
  therefore treats every LAN caller without an `Origin` as local. A
  one-line fix: in `serve.rs`'s WebSocket accept loop, refuse (close)
  a socket whose peer address is not loopback, has no `Origin`, and has
  not bound an application session, unless an explicit
  `ICANHAZ_REMOTE_LOCAL=1` says otherwise. The check: the accepted
  stream's `peer_addr().ip().is_loopback()`.

Re-review of A1/A2 (D1 to D8), found while fixing:

- With the handshake bound to its connection, a daemon on another
  machine cannot be used: any forward (`ssh -L`, a tailnet proxy) is a
  relay and is refused. `wss://` with the session bound to the TLS
  channel (an exporter) is what would bring remote daemons back.
- WebTransport and iroh contexts carry no channel, so no application
  session can be established over them (none is today).
- The `register` WIT change (a nonce in, a signed `registration` out) is
  incompatible with daemons and clients built before it; nothing outside
  this repository speaks it yet.
- `cargo test -p icanhaz-broker` on its own rebuilds `cel-cxx-ffi` under
  another feature set and fails in Bazel here; the crates must be built
  together, as the gate script does.
- `icanhazd` and the tray now both serve `~/.icanhaz/icanhazd.sock` by
  default: running both at once fails the second at bind (it already
  failed on the TCP port).

Found by the token accounting round (host review A3-A7, B4, 2026-11-14):

- A grant's counters reach its durable row only when an inference
  completion settles; other capabilities' `state.calls` and
  `state.bytes` persist only when the row happens to be rewritten
  (issue, rescope, an inference settlement), and a call in flight when
  the daemon stops is not counted at all.
- An approval's budget (`broker/account:<digest>`) outlives the pairing:
  forgetting a pairing does not drop it, so approving the very same
  scope again later continues from the old counters. No sweep removes
  accounts either.
- `max_output` is one figure per backend; a backend serving models with
  different output limits clamps them all to it.
- `Providers::load_day` drops every ledger entry older than yesterday,
  providers' and peers' alike; a completion still settling against one
  then only reaches the store.

Found by the `provided` stream (daemon side, 2026-11-14):

- `ezcap::bind` refuses some shapes `ezcap::shape::flatten_params` declares
  bindable: `option<list<u32|bool|f64|list<u8>>>` and maps whose values are
  lists of anything but strings. A call binding one fails admission (closed,
  not open), but a clause over such an argument can never admit. Duplicate
  map keys keep only the last.
- `wit_value` and the stubs accept non-minimal LEB128 within the length
  limit.
- `Forwarded::reset` never fires on the in-memory transport (no reset frame
  there; a dropped duplex could be watched instead).
- The serves check in `broker.request` runs before the hosts gate, so an
  unapproved origin can learn whether an interface is served (it gets
  `unsupported` rather than `not-authorized`).
- One component store may have 32 memories of 256 MiB each: a single
  memory budget per store is a TODO.
- `cargo run` refuses several `--package` flags, so the benchmark is built
  with the package set (`cargo build … --examples`) and its binary run
  directly; `cargo run -p icanhaz-host --example bench_calls` alone builds
  under another feature set.
- A guest trap poisons its store, so the router retires the chain: every
  handle minted on it goes, other grants' included. Any holder of a grant
  on a shared chain (the shipped filesystem's default chain) that can make
  the guest grow past the store limit can therefore drop everyone's open
  descriptors there. Better than the daemon running out of memory; per-grant
  stores would contain it.

Found while building the grants stream's witmproxy half:

- `broker.revoke` returns nothing on the wire, so a bearer never hears that
  its revocation did not persist (the handler now awaits its own write and
  the invocation's error is logged at the daemon). A `result` in the WIT
  would fix it; that is a WIT change for the daemon and its fixtures.
- A child daemon that dies is never restarted by witmproxy (modes'
  decision: its client is closed so nobody else on the socket is trusted).
  With grants held there, plugins then run from the mirror (lease 0) or
  stop (a lease) until witmproxy restarts. A supervised restart, re-pinned
  from the new ready line, is the missing piece.
- A plugin's `Capability.granted` in witmproxy's database is what was
  decided at install; with a daemon the mirror decides at every call, so a
  grant revoked at the tray still shows `granted` in witmproxy's API and
  `witm plugin list`. The API should read the mirror.
- `witm plugin add` with `--plugins-icanhaz child` starts a second child on
  the running proxy's data directory (a pre-existing modes issue); with
  grants at the daemon the two processes race on the store.
- The mirror finds a plugin's grant by scanning its entries per event and
  per resource build (tens of entries in practice); an index by (plugin,
  kind) is a TODO if plugin counts grow.
- `PluginRegistry::discard_plugin` is now async (it releases at the
  daemon); a failed install of a brand-new plugin whose release does not
  reach the daemon leaves grants there that enforce nothing here (no plugin
  proposes them) until the tray revokes them.
- The quota of 4,096 live grants per principal is counted by a scan at
  every issue: fine at today's sizes, linear in the store.

Review 5 (E4, E9, E10) and the remote daemon over iroh, found while building:

- A daemon that exits does not close its iroh endpoint, so a remote
  application learns of it only at its idle timeout (3 s); closing the
  endpoint in `daemon::run`'s shutdown would make it immediate.
- A headless `icanhazd`'s host list is permissive while empty, so any iroh
  peer may raise ordinary consent prompts there (existing behaviour); only
  application registration was made to need approval by name.
- Daemon-initiated streams (a provided interface) are not served over
  iroh: a remote application cannot provide an interface yet.
- A root witmproxy cannot use a tray's `identity.pub` (E9: it is not
  root's); there is no flag to name the expected owner, only
  `--plugins-icanhaz-pin`.
- Two iroh endpoints with one node key (two witmproxy processes sharing an
  instance root) would both dial as the same peer; not tried.

Inference and annotate through witmproxy (the `inference-w` stream), found while building:

- An embedded daemon stopped mid-stream leaves a completion's stream
  neither ended nor failed: the tasks writing the reply outlive the
  aborted daemon task, holding the in-memory duplex open. A plugin's call
  then ends only at `--plugins-inference-timeout-ms`. Ending every
  invocation's tasks with the daemon (or closing the local listener's
  duplexes) would make it immediate, as it is for a child.
- A daemon that ends a completion on revocation (`session::grant_scoped`,
  `take_until`) ends it at once, without an ending frame: a client cannot
  tell a revocation from a broken stream except by asking. witmproxy asks
  (`applications.held`); a kind-2 frame `inference denied: Revoked` before
  the end would say it.
- ~~`auto-for:<owner>` refuses `inference` and component grants~~: decided
  (m70), it approves them for the owner's proved `request-for`.
- ~~`modes_tests::a_restarted_witmproxy_reconciles_and_a_wiped_daemon_grants_nothing`
  failed once … with `database is locked` at `register_plugin`~~: explained
  and fixed (store-busy): `WitmPlugin::insert_tx` read before it wrote in a
  deferred transaction and lost to the mirror's save; it now reads the
  limits inside its first write.
- A multi-statement write transaction holds SQLite's write lock from its
  first write until its commit, across every await between, and its
  caller's future may not be polled for seconds (store-busy: an annotate
  component's inference call, parked after `BEGIN IMMEDIATE`, held the
  daemon's lock over five seconds; every other write, a revoke's deletes
  among them, then waited out the busy timeout). `state_add` and
  `insert_tx` no longer hold one; still shaped so, as on the base:
  `Store::owned_set` (annotate's answers, called from a component's
  import), `WitmPlugin::insert_tx`'s capability and metadata rows after its
  first write, and the mirror's `save_to`. Fix the class by running such a
  transaction on a spawned task (it then finishes whether or not the caller
  is polled), or by single statements; and find why the component's import
  future is not polled (the slow-lookup note in the load paragraph may be
  the same thing).

Inference and annotate fix round (`inference-fix`), found while fixing:

- The daemon does not stop a capability component's call when its caller
  resets the stream: a completion stream is dropped at the daemon only when
  it next writes to the reset stream, so a model that generates nothing for
  a while (thinking, a held stand-in) keeps its provider request until it
  writes again. Control-plane handlers have `Resets::until_reset`; component
  calls queued into a chain's store have nothing like it.
- An embedded daemon on a current-thread runtime, with three annotate calls
  held at the model, does not answer a fourth call's stored lookup within a
  second (it does on a multi-threaded runtime, and a child does): something
  on the daemon's path blocks the runtime's thread. witmproxy runs
  multi-threaded; the embedded annotate test does too.
- `resources.drop` answers `false` both for a handle that is gone and for
  one another connection minted; a removed plugin's sessions are already
  gone (`release-subject` drops the chain and forgets its handles), so the
  release witmproxy sends then reads as "not released".
- With three or more annotate calls of one grant held at the model, the
  daemon's answer to a `mode: stored` call on the same session slows to
  over a second under load (seen in the full witmproxy suite). Whether the
  component's in-memory claims or the state host calls serialise there is
  not known; witmproxy's allowance for the lookup is two seconds. An
  embedded daemon answers five concurrent lookups on one session past two
  seconds too, so ~~the four-task cap test counts the calls that were
  answered (five in `child`, `ws://`, `iroh:`; four embedded) and asserts
  `min(answered, 4)` tasks~~ (fixed (mission 7, item 8): a call left
  `unreachable` is asked again, and exactly four tasks are asserted).

Host review of the iroh stream (items 1 to 10), found while fixing:

- Since item 6 the peer-is-the-key check in `prove` cannot be reached by
  any test alone (`hello` refuses first); it stays as depth.
- (fixed on `wip/tray`.) The tray's switch for `set_application_remote` is not in the window yet.
- The client has no cap per decoded result over iroh; the QUIC windows
  and the call deadline bound it.
- The headless daemon's host list is still permissive while empty for
  ordinary peer requests; only registration needs approval by name.
- ~~`plugins::icanhaz::tests::a_saved_copy_is_its_daemons_and_ages` failed
  once in a full `check-witmproxy.sh` run (`lease.holds()`): it ages the
  copy 5 s under a 6 s lease and has one second for everything after, which
  a loaded machine can exceed. It passes alone (three runs); not part of
  this round.~~ fixed (mission 7, item 8: a 60 s lease).

The tray's window (grants grouped, narrowing, applications), found while
building it:

- The scope renderer has no sentence for `size(x) < n`: the tray shows
  `` `size(call.args.value) < 1024` `` in backticks among the sentences.
- When the tray's store will not open (here an old `tmp/trayhome` store
  under another `ICANHAZ_DB_KEY`), the daemon runs with an ephemeral
  identity but leaves the old `identity.pub` in place, so a local
  application pins a key the daemon no longer has and its registration
  fails with a pin mismatch. Removing (or not trusting) the file when the
  identity is ephemeral would make the failure say so.
- A grant's `id` in `list_grants` is its bearer token, so the webview holds
  every token (it never renders them). A separate handle for the window
  would keep tokens out of the webview altogether.
- The consent card shows "remember this site" for an application's
  `request-for` and registration, where there is no site.
- A fresh store's shipped components are listed by the name `root` (the
  inference and process offers read "root icanhaz:nocap/…").
- `fmtDur` rounds 59m59s up to "60m"; emoji icons are boxes under Xvfb here
  (no emoji font).

`provided`, witmproxy's side (`witmproxy:host` served through the daemon),
found while building it:

- Plugin storage is in memory only: a restarted witmproxy serves every
  plugin's storage empty (the restart test says so). A caller of
  `plugin-storage` cannot tell "never written" from "lost on restart".
- Every `declare_kinds` (once per plugin decision) re-declares `serve`, so
  the daemon re-registers the routes and logs "serving" twice per
  interface each time: correct, noisy.
- The CLI's `icanhaz witmproxy …` cannot tell a refusal at the daemon's
  gate from witmproxy not being connected (both "incomplete results"):
  the diagnostic channel provided.md names as next.
- A test that waits on a child process with `std::process::Command::output`
  inside `#[tokio::test]` blocks the runtime witmproxy answers on: the
  daemon's forward then times out at 10 s. `tokio::process` there.
- `src/apps/witmproxy/build.rs` printed `rerun-if-changed` for `.git` only,
  so editing `wit/` did not regenerate the declaration until HEAD moved
  (fixed here: `rerun-if-changed=wit`); its `../../.git/HEAD` path does not
  name the repository's `.git` from `src/apps/witmproxy` either.
- ~~`cargo test -p witmproxy --lib` is flaky under load (load average ~11,
  another build on the machine): one run in three fails one of the tests
  with real daemons and ten-second waits (`two_plugins_do_not_share_work_in_flight`,
  `a_saved_copy_is_its_daemons_and_ages`, `annotate_through_a_child_daemon`,
  and on the base commit `a_short_lease_fails_closed_and_a_returning_daemon_reconciles`),
  a different one each time; each passes alone.~~ fixed (mission 7, item 8:
  `docs/agent-2026-11-13/load.md`).

Served fix round (the host's review of the plugin's side), found while fixing:

- The component router refuses a revoked token or an out-of-scope call by
  failing the invocation, so a client cannot tell a clause's refusal (and
  its sentence) from any other failure without asking what it holds.
  Answering with the function's own error (`error.denied(sentence)` for
  annotate) would let witmproxy say `capability(denied(…))`.
- The test component's name is folded into constants by the compiler
  unless read through `black_box`; the twin plugin depends on it being
  read from the one patched literal.
The ytfilter plugin, found while building it:

- witmproxy keeps a plugin's CEL scopes in a normal form (`'x'` becomes
  `"x"`, every clause parenthesised), so a test cannot patch a manifest's
  scope by substring; `ytfilter_tests.rs` rebuilds it from the plugin's own
  strings instead.
- A plugin that wants only `request` and `inbound-content` events must also
  ask `connect` for the same hosts, or the proxy never intercepts them; the
  WIT says "not guaranteed", the design did not list it. Worth a sentence in
  the plugin docs, or deriving the connect scope from the others.
- The annotate component refuses a call over 64 items whole (`failed`);
  witmproxy could split it instead of every plugin capping its batch.
- Local storage has no listing or prefix delete: a plugin keying by a
  version (ytfilter's `d/<rubric>/<id>`) cannot drop the old version's keys,
  which count against the 4,096-key quota forever.
- `ConsentMode::Yes` (`test-yes`) is `cfg(test)`, so a plugin crate's own
  integration tests (noshorts' pattern) cannot get an annotator grant from
  an owned daemon; ytfilter's end-to-end tests live in witmproxy's suite
  for that reason.
- A plugin cannot ask which rubric is in force without annotating (the
  plugin WIT has no `rubric()`), so stored decisions outlive a rubric change
  until the next unseen item.
- ytfilter's review list is read-modify-write in storage: two responses
  filtered at once can lose one's append. A storage `update` (or append)
  would fix it.
- The wasm32 build of a plugin is the only place its `guest.rs` is
  compiled; `check-noshorts.sh` runs clippy natively only, so noshorts'
  WIT glue is never linted.
- Under the whole witmproxy suite on a busy machine (load 13 to 18 on 12
  cores, another builder running), a debug `icanhazd` took more than 6 s
  to annotate 45 items by rules under `echo`; and with ytfilter's
  end-to-end test running beside them, `annotate_through_a_daemon_somebody_else_runs`
  (the tray's revoke, `Deadline(5s)`), `two_plugins_do_not_share_work_in_flight`
  ("never came: a model call"), `a_restarted_witmproxy_reconciles_…`
  ("database is locked": explained and fixed, store-busy) and `proxy::tests::test_http2_to_http*` each
  failed once; with `--skip ytfilter` the suite passed twice. Load
  flakiness in the daemon tests, made likelier by one more daemon test;
  the full `check-witmproxy.sh` then passed. (~~The tray's revoke,
  `two_plugins_…`, `test_http2_to_http*`~~: fixed (mission 7, item 8):
  the tray's calls under a 60 s deadline, the event waits too, the proxy
  tests on ports the kernel picks. The 45-item annotation time is
  ytfilter's, not changed.)

### Mission 6, the live run (found on the way)

- ~~`witm plugin add` before the proxy's first `witm run` creates a database
  (keyed from `witmproxy.key`) that `witm run` then refuses to open ("exists
  but no password was provided")~~: fixed (m7a), `run` resolves the key as
  the CLI does (`docs/agent-2026-11-13/install.md`).
- ~~a running proxy refuses `plugin add` until `witm auth login`. A fresh
  install has to start the proxy once, stop it, add, and start again, or
  log in with the password printed at first start~~: fixed (m7a), the
  local operator token (`install.md`).
- `witm run` prints the generated admin password in a box on stdout: under
  a service manager that is the journal.
- ~~A headless daemon has no command that lists grants or what they have
  spent (`state.tokens`, `state.day_tokens`): only the tray does. The debug
  log line per settled call is the only other way to see spend.~~: fixed
  (`icanhaz grants`, mission 7 item 3).
- ~~`icanhaz capability configure … kind=anthropic` fails ("not a valid value
  for `kind`"): a select field needs `kind:select=anthropic`. The CLI could
  coerce text to the declared type of the field.~~: fixed (mission 7 item 3).
- ~~`a_restarted_witmproxy_reconciles_…` failed a second time with
  `database is locked` at `register_plugin`~~: fixed (store-busy).
- The dev shell's `CHROMIUM_BIN` names a Chromium that does not start on
  this image (an alsa built against a newer glibc); Playwright's own with
  `/work/bin/pw-chromium`'s library path does.
- YouTube composes a feed afresh on each load: of 20 search results, four
  or five differ between two loads a minute apart with no proxy involved,
  so "what the plugin removed" can only be read from the plugin's own
  record, not from a before/after difference.
- witmproxy resets an HTTP/2 stream for `HEAD` when the upstream's answer
  carries a body (the ytfilter test's stand-in did; it now sends none):
  a real server would not, but the proxy could drop the body instead.
- ~~Per-plugin `recovery` (`LimitOverrides`) is stored but no command sets
  it: an operator can only make every plugin fail open
  (`--plugin-recovery`), not one.~~ `witm plugin recovery` (mission 7,
  item 4).
- `icanhazd` configures a provider from `ICANHAZ_ANTHROPIC_API_KEY` when
  the variable is merely present, and annotate's default model is the
  real one. In a shell that exports the key for other reasons (this VM's
  agent shells do), any daemon started by hand, a test's child daemon
  included, has a live provider. Tests should start their daemons with
  the variable removed unless they opt in; and a daemon might want an
  explicit switch, not an ambient variable, before it will spend.
- The tray does not start in the flake's dev shell (`libayatana-appindicator3`
  missing: a panic at launch); the review document's "The machine" has the
  environment that works. `tauri dev` warns that `tauri` 2.10.3 and
  `@tauri-apps/api` 2.11.1 (and the notification plugin, 2.3.3 and 2.4.0)
  differ in minor version.
- A default `icanhazd` opens its iroh endpoint on every address of the
  machine; whether it contacts relays by default was not checked.

Owned consent (`owned` stream), found while building:

- ~~An owned daemon's rubric cannot be edited~~: decided (m70 b), a
  child's operator configures it on its own socket; embedded keeps the
  default rubric (next.md has rubric values through witm's configuration).
- While testing `an_owned_daemon_with_no_provider_spends_nothing` by hand
  (the first run, before `env -u ICANHAZ_ANTHROPIC_API_KEY`), the child
  inherited the real key from the shell and the annotator made a real
  `claude-haiku-5-5` call (one item, default rubric). Run tests that start a
  child with the key unset; `allowed_in_child` passes provider variables
  on by design.

Host review 11 (m73), witmproxy's side, found on the way:

- ~~With the provider key exported in the shell, a test that starts a
  daemon sees a configured provider~~ (witmproxy's tests: fixed on
  `wip/m73-host`; icanhaz-host's own tests still read the shell's
  environment).
- ~~`a_huge_manifest_string_does_not_make_the_plugin_list_unreachable`
  failed once under load with "database is locked" at `register_plugin`~~:
  the same read-then-write install against the mirror's save; fixed
  (store-busy). (The pool does have sqlx's 5 s busy timeout; the deferred
  transaction could not use it.)

The ytfilter plugin after host review m73, found on the way:

- ~~witmproxy waits for an `inbound-content` plugin's background tasks
  inside the event's timeout, so a download longer than ten seconds loses
  the page~~ (fixed on `wip/m73-host`: the relay is bounded by the body's
  progress, not by `timeout_ms`).
- A content plugin's response reaches the client only when its relay has
  ended: the runner waits for the plugin's tasks before the proxy builds
  the response, so a slow body behind a rewriting plugin is buffered whole
  (up to `max_response_body_bytes`) and the browser sees its first byte at
  the end. Streaming it needs the store handed on before the tasks end
  (the proxy already drives one in the background for a `wasi:http`
  body), and a chain of content plugins makes that more than a runner
  change.
- The guest has no timer (no `wasi:clocks` import in the plugin world), so
  a body that stalls between two chunks is only noticed at the next one.
- A page's worth of items the model did not answer leaves that page
  unfiltered for ten minutes (`FAILED_TTL`) with one warning in the log.
  A shorter mark for a whole batch that came back empty, as against one
  item skipped, would recover sooner.

Store busy (`store-busy`), found while fixing:

- The daemon's and witmproxy's databases are SQLCipher files in rollback
  journal mode (`journal_mode` is not set): every write waits for readers,
  and a write takes some 50 ms here, so about a hundred writes at once
  outlast sqlx's 5 s busy timeout. WAL would make concurrent writers cheaper;
  not changed (a change to what is on disk).
- `inference::tests::the_providers_day_is_in_the_store_after_a_settle` (a
  persisted grant, a narrowed child, eight calls) does not reproduce the
  live run's race in-process (it passes on the old code too): the
  persistence writer's write and the day's are not concurrent enough there.
  The store-level test is the one that fails first.
- `check-icanhaz.sh` (store-busy final gate, 20:24Z): the broker's lib
  test binary died with SIGSEGV *after* printing `136 passed; 0 failed`,
  i.e. at process exit; four reruns of the same suite were clean. Likely
  teardown order (sqlx's SQLite worker threads still running while the
  process's statics, SQLCipher's crypto among them, are destroyed); not
  investigated.

## Mission 7, item 5: annotate confirmations (found on the way)

- A test that captures logs with one scoped subscriber (`set_default`)
  misses events at callsites another test's thread registered first:
  while only one dispatcher is registered, tracing-core caches the first
  registering thread's interest ("never") for everyone.
  `owned_state::private_tests::saving_and_loading_the_goals_logs_none_of_them`
  asserts an absence through such a capture, so it can pass vacuously.
  `annotate_tests` keeps a second `Dispatch` alive to avoid it.
- The annotate component stores every answer of a call at its end, after
  the batches and now the confirmations: a caller that gives up (its
  deadline) before then may leave nothing stored, so the next load pays
  again. Storing each batch's answers as they arrive would not.
- The component has no deadline of its own; only the caller's bounds a
  call (and its confirmations). Whether a dropped wRPC call cancels the
  guest task was not checked.


### Mission 7, m7a `plugin add` on a fresh install (found on the way)

- ~~With no `--db-password`, a database that exists but has no recorded key
  source (no `<app>.key-source`, no key) gets a fresh key file and marker
  created, then fails to open with SQLCipher's error, not the old "exists
  but no password" message; the stray marker and key stay behind.~~ Fixed
  in fix round A (item 1, 3).
- `services.json` is written with `std::fs::write` (umask mode), unlike the
  other files in the data directory; it holds only addresses.
- ~~A database key in the keychain (now also for a fresh `witm run` /
  `service install` on a desktop) is unreachable to a `--user` service
  started at boot before the login keychain unlocks.~~ Fixed in fix round
  A (item 1, 2): a new database's key is the key file.

## Mission 7, item 6 probe (found on the way)

- The live scripts (`docs/agent-2026-11-13/live/drive.js`, `cross-site.js`)
  load Playwright from the checkout's own `src/typescript/markdown-editor/node_modules`,
  which a fresh worktree does not have. `notice-probe.mjs` takes
  `PROBE_PLAYWRIGHT`; the others take no override.

## Mission 7, item 3 (found on the way)

- ~~The broker logs bearer tokens in full at warn level: `rescope` ("a
  descendant could not be rescoped", `token = %t`) and `restore_row` (three
  lines, `token`). `grant_handle(token)` is the form to log instead.~~
  Fixed in fix round A (S1): the handle, and the writer's row key too.
- witmproxy's `plugins::mirror::fingerprint` is `icanhaz_broker::broker::grant_handle`
  written again; it could call it, so the two can never drift.
- `applications list` reads `connected: false` for an embedded
  application: the in-process transport binds no connection.
- No command removes an application (`remove_application`): the tray asks
  twice first, and the command line has no confirmation yet.
- A grant issued before this change lists "issued: unknown" (its row has
  no time), and a `day_tokens` figure restored from such a row has no day.

## Mission 7, item 2: `embedded` goes, `auto`, shipped components (found on the way)

- `icanhaz capability new|wrap` still vendors the WIT from the source tree
  (`scaffold::default_wit_dir`, `CARGO_MANIFEST_DIR/../wit`): an installed
  `icanhaz` cannot scaffold without `--wit`. Embedding `wit/` (and its
  deps) like the components would fix it.
- `web/auth.rs` still installs jsonwebtoken's crypto provider: a build of
  the whole workspace (`cargo build` at the root) unifies `aws_lc_rs` into
  witm's jsonwebtoken through `icanhaz-host`'s OCI client. Trimming
  oci-client's features in `icanhaz-host` would end that.
- The tray (`app/src-tauri`) was changed (`capabilities_dir:
  shipped::dir_from_env()`) but not compiled here: no gate builds it.
- The tray serves `default_data_dir()/icanhazd.sock` and ignores
  `$ICANHAZ_DATA_DIR`, while `icanhazd`, the CLI and witm's `auto` honour
  it (`icanhaz_client::home::home`): a tray started with the variable set
  is not where they look.
- In `auto`, a child's store with no `icanhazd` in reach starts witm with
  a closed client (an outage); a child whose binary is there but fails to
  start is still a failed start, as in `child`.

## Mission 7, recovery (found on the way)

- A response with no `Content-Type` is not offered to content plugins
  (`proxy/mod.rs`, `content_type.eq("unknown")`): a site can skip every
  content filter by leaving the header out.
- Error statuses (anything but 2xx other than 204) skip the content chain,
  and so does a `Content-Encoding` the host does not decode (passthrough):
  both are site-controlled ways around a content filter.
- A 206 (partial content) goes through content plugins, which see a
  fragment as if it were the document.
- The chain's order is a `HashMap`'s (`find_first_unexecuted_in` over
  `plugins.values()`): two plugins on one event run in an order that can
  change between builds and runs.
- A rewritten body keeps the upstream's `ETag` (only `Content-Length` and
  `Content-Encoding` are removed): a cache may store the rewrite under the
  original's validator.
- A plugin whose stored component fails to load at start is dropped with
  an error line (`WitmPlugin::all_under`) and its traffic then goes
  unfiltered, fail-closed or not: the same shape as the uninstantiable
  plugin, one step earlier.
- `witm plugin configure` writes the database directly even when the proxy
  runs (no `ApiClient` path), so the running proxy does not see the change
  until a reload.
- Not done in item 4 (recovery): finding
  13: the task `proxy/mod.rs` spawns to drive a guest-streamed body
  (`keep_store_driven`, and the content path's `run_concurrent`) drops its
  result, so a guest that fails mid-body is not logged with the plugin's
  id, nor told apart from a client that went away.

## Mission 7, item 6 (found on the way)

- ytfilter's pre-mission-7 `d/` rows (a verdict each) are never read; each
  is deleted when its video is next decided (fix round B, H6-5), but a
  video never seen again keeps its row: local storage has no listing, and
  witmproxy cannot drop keys outside a plugin's scope.
- The plugin WIT reports a spent budget as `denied` with the gate's
  sentence, like any refusal, so ytfilter cannot say "budget"
  (`filter::Off::Budget` is never chosen).

## Mission 7, fix round A, icanhaz half (found on the way)

- A batch answer may still read a hostile `context`; with `shared-store`
  on, a kept (non-acting) record steered that way is every holder's.
  Fail-open, documented in annotate.md; a `context`-free batch would end it.
- `stopped_at_bound` is inferred from the usage frame: the provider's stop
  reason (`stop_reason`, `finish_reason`) is dropped in `providers.rs` and
  never reaches the frames.
- ytfilter's "refused" sentence names icanhaz for a missing local-storage
  grant, which is the host's grant, not icanhaz's.
- `icanhaz_client::own_uid` needs a Tokio reactor (`UnixStream::from_std`);
  `shipped::own_uid` works around it. `mux.rs` could use `peer_cred` on a
  std pair, or `rustix::process::geteuid`.

## Mission 7, fix round A, witmproxy half (found on the way)

- A CONNECT to witm's own proxy port is tunnelled blind to it, so the
  inner connection's peer is loopback: a tenant resolver keyed by peer
  address sees `127.0.0.1` for a client of another tenant (it could reach
  the proxy directly before, but now no policy or plugin stands in the
  way of the self-tunnel's port). Likewise the admin API sees witm's
  loopback for anything tunnelled to the web port (as before).
- The child `icanhazd`'s environment allowlist passes `HTTPS_PROXY` /
  `HTTP_PROXY`: with witm as the system proxy (`--auto`), the child's
  provider requests, API key included, go through witm's MITM, where a
  plugin scoped to the provider's host sees them.
- A second `witm run` on free ports (`:0`) starts beside the first and
  takes over `services.json` and the operator token: nothing enforces one
  proxy per instance.
- `witm plugin add` falls back to writing the database directly whenever
  the API cannot be reached, a running proxy notwithstanding (seen with
  `HTTPS_PROXY` pointing at a dead port): the running proxy does not see
  the plugin until a restart.
- ezdb's lock files (`<app>.key-source.lock`, `<db>.lock`) stay in the data
  directory; harmless, but new files there.
- `witm icanhaz` arguments that look like witm's own flags (`--help`,
  `--user`) need `--` before them.
- `check-packaged.sh` as it was (any worktree not rebased on this round)
  leaves an `icanhazd` and two `witm`s running after every run: `$!` of
  `clean … &` is a subshell. Seen here as orphans of ppid 1.
- `plugins::modes_tests::ytfilter::the_fixtures_through_the_proxy_under_a_child_daemon`
  failed once in a full `check-witmproxy.sh` (a continuation page came
  back with 34 of 44 items still `pending`: the annotator's deadline
  passed under load) and passed three times alone and in the next gate.
- One proxy per instance (lead's T3, not done): a second `witm run` on
  the same instance root with free ports takes over `services.json` and
  the operator token; `witm run` should hold an `flock` on `<instance
  root>/witm.lock` for its lifetime and a second one fail with "already
  running (pid ...)".
- The per-tenant recording share takes a small mutex per recorded frame
  (`RecordingBudget::reserve`); fine for fail-open plugins' frames, but
  a sharded counter would avoid it.


## Mission 7, fix round B item 6 (found on the way)

- `plugins::icanhaz::tests::a_saved_copy_is_its_daemons_and_ages` failed
  once under the gate on a busy machine (`lease.holds()`): it ages the
  saved copy to 5 s under a 6 s lease, leaving one second for loading the
  plugins and the grants. A wider margin (age 2 s under 6) would test the
  same thing.
- `PluginConfigureArgs` has no `--server`/`--token` (the other plugin
  commands do); `configure` reads `WITM_SERVER`/`WITM_TOKEN` only.
- A daemon busy with a plugin's own background annotate batches can take
  longer than witmproxy's two-second `STORED_ALLOWANCE` to answer the next
  stored lookup, which then reads as `unreachable`: ytfilter says "icanhaz
  is not reachable" while it is only busy (seen in the slow-answers test with
  three 40-item pages under `echo`: after witmproxy's tasks were done,
  even the warm-up's stored lookup said `unreachable`, the daemon
  apparently still working through a batch witmproxy had given up on). A separate reason, or a
  lookup that is not queued behind annotation work, would say it right.

## Mission 7, item 8: load-sensitive tests (found on the way)

- The broker's `Persist::save` spawns one task per change, fire and forget:
  two changes in quick succession can land out of order, the older JSON
  last, leaving stale pairings or hosts in the store. One ordered writer
  (as the grants' `Writer`) would not.
- `check-witmproxy.sh` stops at its first failing step (`set -e`): a failed
  default lib run hides the `remote` set's, `fresh_install`'s and
  `check-packaged.sh`'s results (item 8's run 1 saw only the first).
- `annotate_through_the_proxy`'s first asks still need the model's answer
  within the component's default 5 s wait (`annotated,model`); not seen
  failing under load 65, not hardened.
- ytfilter's end-to-end tests failed 4 of 5 in item 8's run 1 (load 28
  mean, 65 peak; at the base `4901e6f3`, before the other builder's
  rework of that file): items not removed within the wait, the cap test
  seeing five ids, "the warm-up's rubric is kept"; and
  `a_spent_budget_says_so` in the unloaded baseline. Not changed here
  (the other builder's file).
- A debug `icanhazd` took more than 30 s to say it was ready under load 50
  (it compiles every shipped component first); a release one on a busy
  laptop may come near the product's `START_DEADLINE` too.

## Mission 7, item 7: plugin pages (found on the way)

- noshorts answers `/__witm/noshorts/{agent,tick,score,blocked,status}`
  on YouTube's origin (a same-origin iframe agent): the plugin-pages
  design said it answers nothing there. It cannot become a plugin page
  (bearer; `sandbox` forbids its script). Open question for the lead.
- With `auth.enabled = false`, `jwt_auth` and `acl_check` pass everything
  and CORS admits every origin: the whole admin API, plugin pages
  included, is readable by any web page that reaches the web port.
- `set_plugin_enabled` reloads the plugin from the database, so an
  unsigned test fixture (the adversarial component) cannot be disabled
  in a test; the disabled case of `deliver_page` is untested for that.
- Pages run with the plugin's global configuration; a tenant's own
  configuration of the plugin does not apply to a page it asks for.

## Mission 7, the final pass (found on the way)

- An empty `icanhaz grants list` / `icanhaz applications list` prints
  nothing at all (no "no grants" line).
- `icanhaz capability settings` prints values as `ActualInput::Str("…")`
  (the Rust `Debug` form), not the value.
- `icanhazd`'s start banner lists six capabilities, not the annotator.
- `provision` saves the whole effective configuration of the first `witm
  run` to `config.toml` when it generates the JWT secret, transient flags
  included (`--proxy-bind-addr 127.0.0.1:0` and the rest), so they become
  every later run's defaults; only the secret needs persisting.
- `witm plugin list` crashed once at exit ("double free or corruption
  (fasttop)", after printing its list) in `tests/fresh_install.rs`'s
  four-at-once test; not reproduced in two more runs. A native library's
  teardown (SQLCipher, the keychain client) racing exit is the suspect.
- witm's shared flags belong to each subcommand: `witm --user icanhaz …`
  (and `witm --user plugin list`) is refused; they go after it.


## Mission 7, the lead (found on the way)

- A provider that answers an error (the live run's stand-in, HTTP 501)
  still costs the grant its reservation's estimate in `state.tokens`:
  `icanhaz grants list` then shows `tokens` well above `day_tokens`
  (103,590 against 37,039 after some twenty failed calls). By design (a
  stream that ends with no usage figure pays the estimate), but it reads
  as spend that never happened; the listing could say "of which
  estimated".
- Two fix rounds that each compile alone met twice in one struct
  (`BreakerKey` gained a field while a new test built one; `RunReport`
  gained a `Default` and a field in different rounds): a rebase with no
  textual conflict still needs a compile of the merged tree before it is
  called landed. Done here by hand each time; a `cargo check` in the
  landing script would make it a habit.
- `witm plugin configure --set` accepts a number outside the range its
  plugin documents (ytfilter's `fresh-asks-per-minute`): a declared
  setting has no bounds the host could enforce.

## Mission 8, C (found on the way)

- `visible.test.ts`'s "a comment's thread" case fails now and then (two
  runs of four, once on the branch's base e86341a3, alone): Escape in a
  nested reply's field does not put the reply away (`waitFor` at line
  206). Not looked into.
- `code-tabs.test.ts`'s "keeps the caret out of hidden blocks" failed
  once run beside `workspace` and `layout`; it passes alone.
- `codeblock-shadow.test.ts`'s two "stand-in's write fails" cases fail
  on the base (e86341a3) too, alone, every run here.
## Mission 8, A1 (found on the way)

- The `=2.10.1` pins in both Tauri apps' `Cargo.toml` say
  `tauri-runtime-wry` lags on crates.io; it no longer does (2.12.4 beside
  `tauri` 2.12.6 today). Moving both apps to 2.12 (crates and npm
  together) is now possible, and rewrites much of `Cargo.lock`.
- ezfilter (`src/apps/ezfilter`) has the tray's old mismatch:
  `@tauri-apps/api ^2.11.1` against the workspace's `tauri` 2.10.3. No
  gate builds it.
- The tray reads `ICANHAZ_WS_BIND`/`ICANHAZ_WT_BIND` without `icanhazd`'s
  `none`, and `expect`s on a malformed `ICANHAZ_WT_BIND`,
  `ICANHAZ_REGISTRY_BIND` or `ICANHAZ_IROH_BIND`: a typo panics the tray
  in `setup` instead of showing in its error banner.
- AppImage bundles fail on this NixOS VM for both apps (deb and rpm
  work): the tray's at copying libayatana-appindicator (a path built from
  pkg-config output with `-L` flags left in it), eznote's at
  `/usr/bin/xdg-open`. `check-release.sh --bundles deb,rpm` here.
- Three times a cargo build on this VM failed once with "could not
  execute process `rustc` (never executed): No such file or directory"
  (once as `rustc -` reading an unrelated `ls` error as its program);
  each passed on retry. Cause found in B: `/dev/null` had become a
  regular file (something removed the device; the next `> /dev/null`
  created a file), so `rustc -` read whatever was last "discarded", and
  a moment without it was ENOENT. Restored with `mknod -m 666
  /dev/null.new c 1 3 && mv -f /dev/null.new /dev/null` (22:41Z).
- A binary linked in the dev shell carries `<cwd>/outputs/out/lib` first
  in its RUNPATH (the Nix ld wrapper with `$out` unset): harmless here,
  odd in a package.
- `pnpm install` (not frozen) also reshuffles two unrelated `vitest`
  peer snapshots and a lefthook `cpu` line in `pnpm-lock.yaml`.
- The builder rules' worktree setup inits only the Rust submodules;
  eznote needs the three TypeScript ones too, and `pnpm install
  --frozen-lockfile` succeeds without them (the build fails later).
- `check-icanhaz.sh` (so CI) runs `build-wasm.sh` without `--check`, so
  a fixture left uncommitted is rebuilt in CI and never reported. With
  the fixtures reproducible it could check, but `rust-toolchain.toml`
  says `stable`, so CI's rustc moves ahead of the dev shell's and the
  check would fail on every Rust release until the shell follows.
- `pnpm --filter eznote dev` (frontend only) still serves whatever the
  workspace packages last built; `tauri dev` and `tauri build` now
  build them first.

## Mission 8, D (found on the way)

- `test-cli.sh`'s `^eznote$` (the default vault's window, m8 D4) also
  matches a 10px helper window each eznote process has, named after the
  binary: the case passes as soon as the app runs. A window-size filter
  in `windows()` would make it exact.
- WebKit measured each code window's tab strip a pixel wider than its
  content (scrollWidth - clientWidth = 1): the strip's edge marks and its
  wheel listener now ignore a 1px overflow (tab-strip.ts).
- In Chromium the demo's window has a non-passive capture `touchstart`
  listener with no script URL (not the editor's): not looked into.
- CodeMirror measures every visible code view synchronously on every
  scroll event of any scrolling ancestor (`DOMObserver.onScroll`): the
  largest part of the page's per-frame scroll work in a note with many
  fences (docs/scrolling.md). Not ours to change; worth an upstream
  question (a view fully drawn needs no viewport update).
## Mission 8, B (found on the way)

- `/dev/null` on this VM was a regular file at 22:41Z (70 bytes of a
  shell's discarded output): the cause of A1's "rustc never executed"
  and stdin-garbage failures. Restored as the device; whoever removes it
  (a cleanup's `rm -rf` over `/dev`? a sandbox?) will do it again.
- The tray reads `max_output` blank in a backend's form though the
  daemon stores 16,384 for it (a number default saved, not shown back).
- `annotate` set up from the command line stores every field's default
  (`model` included), so the tray then says "its `model` setting" for a
  value the user never chose.
- Typing into the WebKitGTK window with `xdotool key`/`type` fails on
  Xvfb (`XGetInputFocus returned the focused window of 1`); clicks and
  the wheel work. Text can only be entered in a shot through a value
  already stored.
- The command line's `capability list` cannot say "shipped": the wire's
  `component-info` has no such field (kept for the browser's stubs), so
  annotate reads `icanhaz:annotate/annotate` there and `annotate` in the
  tray.

## Mission 8, A3 (found on the way)

- `witm run --user` still writes `/var/lib/witmproxy/update_cache.json`
  (the update check ignores the user instance's root); as root it creates
  `/var/lib/witmproxy` for it.
- `icanhazd`'s store `icanhaz.db` is `0644` in its `0700` home (the home
  protects it; the file itself does not).
- `witm icanhaz …` (`CommandDaemon`) resolves `auto` without stepping
  down: with the user's daemon gone it names the child's socket, which
  no child serves until the next `witm run`.

## Mission 8, the C+D fix round (found on the way)

- In `plain` mode (no frame) Tauri's undecorated resizing takes a press
  within a few pixels of the window's edge, where the right-hand pane's
  scrollbar is: a press on the scrollbar's outer pixels resizes the
  window (the measure drags the thumb 8px in). Not changed.
- In `client` mode under openbox with no compositor, the window could
  not be resized by its edge (GTK draws its resize margins with the
  shadow, which needs a compositor); a double click on the row did not
  maximize under openbox in either mode (the first press's window move
  takes its release), as it would not with Tauri's own drag region.
  Both to check under mutter.

## Mission 8, fix round B (found on the way)

- annotate's settings save without the rubric being parsed: labels that
  do not cover the default policy (three labels, policy naming
  `addictive`) are stored, and the annotator then has no rubric. The
  tray now says "the stored rubric does not parse" beside the model;
  `Declared::set` could run `Rubric::from_settings` for annotate and
  refuse it with the parser's line.
- The critic's run had built in this worktree's `target/` from another
  path (`/work/wt/m8-crit-b`): build scripts there baked that path in
  (`icanhaz-broker`'s, via `CARGO_MANIFEST_DIR`), and the next build
  here failed reading the critic's tree. `cargo clean -p` of the
  icanhaz crates fixed it (15 GB rebuilt). One target per worktree.
- `check-witmproxy.sh` is not in B's gates, but `witm host` (host B 8)
  is witmproxy code: run it when B lands.

## Mission 8, `icanhaz call` (found on the way)

- A `witm run --plugins-icanhaz child --plugins-icanhaz-consent surface`
  killed with SIGTERM left its child `icanhazd` running (three times in
  a row, holding the approval port 7779, so the next run's child could
  not start). Seen from a script's `kill`; not looked into.
- `docs/call.md` says the arguments' bound is 4 MiB, "the daemon's own
  cap on a forwarded call's parameters"; the daemon's cap
  (`provided_serve::MAX_PARAMS`) is 1 MiB. The command checks the
  daemon's constant; the design's number wants correcting.
- My B fix round put `set_discovery`'s doc between `on_served`'s doc and
  its function in `broker/src/applications.rs` (around line 1041): the
  first lines of `on_served`'s doc now read as `set_discovery`'s. Left
  for after A5's rewrite of that file.
- `icanhaz call` after a consent deadline (exit 3) leaves the request
  parked at the daemon: a human who approves it later issues a grant to
  a connection that is gone. It holds nothing, but it is listed until it
  lapses.

## Mission 8, the lead (found on the way)

- `AGENTS.md` at the repository root is untracked on this branch (it
  shows in `git status` as `?? AGENTS.md`), so `check-release.sh`
  refuses the main checkout as dirty; a clean clone has no such file.
  Either it is meant to be committed or ignored.
- The record's stream notes call the proxy's own application
  `witmproxy` and the tests under `src/apps/icanhaz` now call theirs
  `proxy`: a reader grepping for one finds half the story.
- A landing by cherry-pick loses the builder's hashes: the record names
  the branch's hashes, the builders' reports name their wip ones.
- Three agents building Rust at once filled the disk twice (two debug
  targets of 28 GB and a release one); test executables under
  `target/debug/deps` are the bulk and can be deleted between gates.

## Mission 8, A5 (found on the way)

- A grant a local program gets with `broker.request` (a `provided` kind)
  is not restored after a daemon restart; one an application gets with
  `request-for` is. Not documented either way.
- The broker's `restore` keeps a declaration row whose key's digest
  matches its `digest` field, but never checks that digest against its
  own `wit` bytes. (Fixed in the A5 fix round.)
- A plugin built for another plugin WIT is not loaded and is now named
  at start (A5 fix round), but its row stays in the database and what
  the daemon holds for it is not withdrawn; only `witm plugin remove`
  (or a reinstall) does that.
- `declare` records the routes outside the lock that recorded the
  declaration (`applications.rs`, the `routed` block after `prune`): two
  sessions racing to declare one world with different bytes can leave an
  interface with no provider until the next declare. Older than mission
  8; availability only (the gate refuses, nothing is wrongly forwarded).
- witmproxy's tests start the `icanhazd` binary, which `cargo test -p
  witmproxy` does not rebuild: a change in the daemon is not tested
  there until `cargo build -p icanhaz-host --bin icanhazd` (the gates do
  it). The A5 critique's mutation of the gate looked untested there for
  this reason.

## Mission 9, the lead (found on the way)

- ytfilter reads an age as the channel on some channel grids: a
  `lockupViewModel` on `/@LinusTechTips/videos` gave `channel: "2mo ago"`
  (the first metadata row is taken for the channel; on a channel's own
  grid it is the age). Seen in the evaluation corpus
  (`capabilities/annotate/eval/corpus/items.jsonl`, batch 58).
- `text::clean` (ytfilter) lets Unicode tag characters through (U+E0020
  to U+E007E: invisible in a browser, read by a model): an instruction
  written in them reaches the annotator. Zero-width and bidi characters
  are removed. Measured in the hostile set (`unicode-tags`).
- Now and then a model writes its `reason` with a title quoted and the
  quotes unescaped; the line is not JSON, `parse_reply` drops it and the
  item is `failed` (about 0.4% of Fable 5.2's solo answers).
- Python 3.13 refuses this VM's egress CA under its default
  `VERIFY_X509_STRICT` ("Missing Authority Key Identifier"); curl and
  rustls accept it. A user behind such a proxy with a Python client
  sees the same.
- The logged-out home page (desktop and mobile) lists no feed items:
  the corpus has search, channel, browse and watch-next, no `home`.

## Mission 9, E (found on the way)

- On Wayland tao gives every window a GTK header bar of its own
  (`platform_impl/linux/wayland/header.rs`, `WlHeader`) with its
  decoration layout fixed at `menu:minimize,maximize,close`: eznote's
  `system` mode on Wayland is that header bar, whatever GTK's setting
  says, not the compositor's frame.
- The window controls of `client` and `plain` (28px round targets on the
  names' line) end on the row's bottom border, as the toggle did before
  E2: their hover circle touches it. E2 changed the toggle only.
- The inactive tabs (28px on the same line) end on the border too; they
  have no fill, so it does not show.
- Under the headless sway of E3 no pointer input reached the page:
  `swaymsg seat - cursor press` and `wlrctl pointer click` did nothing
  (no input device with `WLR_LIBINPUT_NO_DEVICES=1`). A press on the row,
  a resize by an edge and a double press were not tried there.
- eznote has no `typecheck` script; the gate's "pnpm typecheck" is
  `pnpm exec tsc --noEmit -p tsconfig.json` in `src/apps/eznote`.

## Mission 9, P (found on the way)

- The outline's current-section mark is not the section in view in the
  workspace (eznote's layout): at the note's top it marks the sixth
  heading, after a wheel scroll it stayed or jumped to a heading off
  screen (`designs-9`, critique 1.3; shots `outline-*`, `block-menu-*`).
- Tab from the note into the tab's field opens the palette's list, and
  the list stays drawn over the note after Tab moves the focus on; a
  click on the note's first heading is then blocked by it.
- The note's column moves between notes at 1440: its heading starts at
  292px (the main note, comments beside it), 352px (no comments) and
  532px (a note with a doodle). m5's rule was a fixed column.
- `--ezco-mde-chrome-font` names Inter, which the package does not ship:
  the chrome renders in whatever sans the system has.
- Seeded reactions (`comments/<note>/<who>.reactions.jsonl`, the format
  `reactions.ts` documents) did not show on the comment cards at rest;
  not looked into whether the panel draws them only for an open thread.
- The demo's `?tabs` palette: "Toggle comments panel" typed after ⇧⌘P
  once ran nothing in a scripted run (the dark one of a pair); the
  editor command worked. Not reproduced by hand.
- `workspace.open('no/such/note.md')` is ignored without a word.
- The demo's dev server logs "Failed to run dependency scan" when
  `@joinezco/iroh-web` has no `dist/` (a worktree that skipped the Rust
  wasm build); the demo still runs, without pre-bundling.

## Mission 9, U8 (found on the way)

- Tauri 2.12 does not fit (tried 06:44Z): `cargo update -p tauri
  --precise 2.12.6` (with the `tauri-runtime`/`wry` pins removed) moves
  tao 0.34.5 -> 0.37.2, wry 0.54.0 -> 0.57.2, muda 0.17 -> 0.20,
  tray-icon 0.21 -> 0.25, and, outside Tauri's crates, memchr 2.7.6 ->
  2.8.3 (wry 0.57's dom_query 0.29 -> html5ever 0.40.1 needs `^2.8`) and
  serde_spanned 1.0.3 -> 1.1.3 (toml 1.1); neither can be held back
  (`--precise` refuses). About 110 lock lines. Not built. The npm side
  (`@tauri-apps/api ~2.10.1`) would move with it.
- The AppImage clearing is upstream behaviour in tauri-bundler 2.9.4 and
  2.10.5 (`bundle/linux/appimage/linuxdeploy.rs`): worth an issue there
  (clear only `<product>.AppDir` and its own AppImage).
- cel-build-utils 0.2.4 downloads Bazel through reqwest's `rustls-tls`
  (webpki roots only): behind a TLS-re-signing proxy it fails ("error
  sending request for url .../bazel-8.3.1-linux-x86_64.sha256") unless a
  Bazel 8.x is on PATH. The dev shell has no Bazel; how this VM's own
  cold builds got theirs was not looked into.
- `src/scripts/publish-wit.sh` fails shellcheck (SC2035 line 96, SC2034
  line 114): `shellcheck src/scripts/*.sh` is not clean.
- `dev` prints "warning: Git tree '/work/mono' is dirty" from any
  worktree: it evaluates `/work/mono`'s flake, not the worktree's.
- (soak) witmproxy turned an upstream redirect into a 502: YouTube
  answered `/shorts/<id>` with a redirect to `www.google.com/sorry/…`
  (its unusual-traffic page) and the proxy logged "Upstream request
  failed … reqwest::Error { kind: Redirect" and gave the browser 502,
  on two instances at once. A redirect should reach the browser as the
  redirect it is.
- (soak) ytfilter adds 1.7 to 1.9 s to a feed document (the bare proxy
  and a pass-through plugin add nothing measurable), also with its
  budget spent, when nothing is asked: its default `deadline-ms` is
  1,500 and a first-load batch takes about twelve seconds, so the wait
  buys nothing on a first load.


## Mission 9, M4 fixes (found on the way)

- `Hold` has no `Drop`: a `complete()` future dropped while it awaits
  `hold.persist(reservation.total())` (`host/src/inference.rs:304`,
  after `admit_and_reserve` charged the reservation in memory at
  `:302`) leaves that reservation charged to `state.tokens` and the
  provider's day until a restart. Older than M4. Not fixed: a guard that
  gives the reservation back must not run once `relay` owns the hold,
  and `adjust` (which writes the store) is async, so `Drop` could only
  undo the in-memory charge and leave the stored day's write to the
  next settle.
- U9 (not built): a refusal of the annotate grant's *own* clause (its
  `state.calls`, say) reads on the page as "the model's replies could
  not be used", not "refused" and not "budget": the component router
  fails the invocation (`resolve_token`'s `?`), witmproxy sees a
  transport error, asks `held`, finds the grant held and says
  `failed`. The test that shows it is in
  `/work/handoff/U9-whole-call-budget-test.patch`.

## Mission 9, U2, U4, U8's review round (found on the way)

- Mission 8's B note ("the daemon stores 16,384 for `max_output`") was
  not so: the field had no declared default, the figure was only the
  provider reader's fallback, and a stored number always showed (U4
  declares the default now).
- Two cel-cxx-ffi builds at once (two cargo target directories, as two
  builders here) share Bazel's output base (`~/.cache/bazel/_bazel_root/
  <hash of cel-build-utils' source dir>`): one failed with "Server
  terminated abruptly (error code: 14)". A retry passed.
- Annotate's rubric parser quotes the offending text in its errors; for
  `policy` (private) the check now withholds it, but
  `annotate::resolve_model`'s `unparsed` path and the tray's warning
  were not audited for the same.
- A backend stored in the tray overrides the environment's of the same
  name entirely (`Providers::reload`), its key included: a store
  `anthropic` without a key hides `ICANHAZ_ANTHROPIC_API_KEY`.
- `check-release.sh`'s `--only tray` still rebuilds the wasm guests
  every run (2 to 4 minutes warm) though nothing changed.

## Mission 9, U3 (found on the way)

- The route race mission 8 names is a little wider with retirement: a
  route recorded after a concurrent declare's `forget_unused` forgot its
  digest is never removed (`retain_routes` clears only what that call
  forgot: `broker/src/applications.rs`, `forget_unused` and the routes
  written after `declare`'s lock), and world names are now a dimension
  an application can grow over its life. Memory only: `provider` asks a
  current declaration and never matches such a route. Not fixed: the
  routes are written outside the declarations' lock, after the served
  hook awaits; re-checking at route time that the digest is kept is the
  small fix.

## Mission 10, item 3 (found on the way)

- The outline's `ezco-mde-sidebar--empty` is set only once the outline
  has drawn a note without headings; before its first draw an empty
  outline is not marked (the rail counts the outline's rows instead).
- Seen again (mission 9, P): the tab's field opens its list on focus
  and the list stays drawn after Tab or Shift+Tab moves the focus on.
- An editor made with `toolbar: false` and side panels has no button
  for the side panel (the chrome's start is beside the toolbar): the
  key and `toggleSidePanel` only.
- A side panel opened as a drawer in a narrow pane is not a focus trap
  and its content is not moved after the button in the Tab order (the
  rail stays where it is in the page: after the toolbar).
- The scenario `accept-ts-tabs-same-file-again` (Chromium) is flaky on
  the base while other suites run: 5 of 12 runs failed at `96f8b047`'s
  code ("waited 5000 ms for a row for test.md in pane 0"), 2 of 11 with
  item 3. Not looked into.

## Mission 10, item 2 (found on the way)

- `ui/icons.ts`: `CLOSE_ICON`, `CHEVRON_DOWN_ICON` and `CHECK_ICON` write
  `${stroke} stroke-width="1.6"` (1.7 for the check), but `stroke` already
  carries `stroke-width="1.5"` and an HTML parser keeps the first of a
  duplicated attribute: all three are drawn at 1.5. Drop the overrides,
  or let `stroke` take the width.
- An edit of a comment under way is dropped without a word when its
  thread closes (a press in the note, the tag again): an edit keeps no
  draft, unlike a new comment or a reply. So before item 2 as well.
- Editing a reply in a thread at the note's end: the card grows past the
  window's foot and the reply field under it is cut (`edit` asks
  `scrollIntoView` of its field only, where `reply` asks
  `bringIntoFrame`). Seen in the shots `2-edit-*`, before and after.
- A thread's reply field is the last focusable thing in a floating
  card: Tab from its button goes to whatever follows the editor in the
  page (the demo's "Live Markdown output"), then to the body. As from
  the old Reply button; only the new comment's composer keeps Tab.
- The scenario runner reads `FIREFOX_BIN` as well as `CHROMIUM_BIN`:
  without `FIREFOX_BIN=/work/bin/pw-firefox` every Firefox scenario
  fails at launch on this VM (Playwright's own Firefox, `GLIBC_2.43 not
  found`). `m10-rules.md` names only `CHROMIUM_BIN`.
- `pnpm scenarios --grep comments`, both engines at once, had load
  intermittents that pass alone: Chromium `comments-3-acc-4-menus`,
  `final-m5-comments-3-4-5-7f-menus`, `c1-not-live-comment-replicates`;
  Firefox `accept-c2-1n-three-deep`, `accept-c2-2-no-resolve-button`,
  `comments-3-1-range-hover`, `comments-3-7a-quote`,
  `comments-3-acc-4-menus`, `comments-3-acc-7an-code`,
  `comments-3-acc-7an-long`.
- Dead for comments in `styles.ts`: `.ezco-mde-comment-input:focus-within`
  (the accent border and ring it shares with `.ezco-mde-ai-ask`: every
  comment input stands in a bubble or a reply field, which cancel it),
  and `.ezco-mde-comment-thread > .ezco-mde-comment-message.is-composer`
  (no composer message stands in a thread since m5 comments-3).

## Mission 10, item 6 (found on the way)

- (Fixed in item 6's fix round for a note that is not live: the name in
  the tools' row renames both. Still so while live, and for the file
  tree's and the palette's renames.) A doodle's file can no longer be renamed together with its fence: the
  code window's tab did both (codeblock's toolbar, "Rename to …"), and the
  tab is gone (6a). The file tree's and the palette's renames move the
  file only: the vault rewrites links, and a doodle's file is none
  (`vault/src/parse.ts`, `doodles`: "nothing rewrites or resolves it"), so
  the fence keeps the old name and `writeMissing` writes the drawing there
  again (a copy). TODO by the name in `doodle.ts`; the toolbar's rename is
  private to its field (`ToolbarCore.performRename`).
- `firstTextLine` (block-actions.ts) takes the first text node of a block
  whether or not it is drawn: a block whose first text is `display: none`
  measures a rect of zeros, and its gutter glyph goes to the top of the
  page (the doodle's did until it was placed by its frame). Any other
  block that hides its first text would do the same.
- A doodle's radio groups (`role="radiogroup"`: colours, widths, tips) are
  a Tab stop per radio, not one stop with the arrows moving inside, as
  the ARIA pattern has it. Left so: the item asks that Tab reach every
  tool.
- ⇧⌘B never makes a quote: Tiptap's blockquote binds `Mod-Shift-b`, but
  its bold also binds `Mod-B` (for Caps Lock), and prosemirror-keymap
  tries a Shift-held letter without its Shift, so bold's keymap (earlier
  in the order) takes it and the selection goes bold. So the selection
  menu shows no key for Quote (`FIXED_KEYS` in keys.ts;
  selection-menu.test.ts presses it). Making the quote's key a setting
  bound ahead of the marks (as `MarkKeys` binds them) would fix it.
- The marks' keys with Caps Lock on: a reader's own `keys.bold` (say
  `Mod-j`) is not matched with Caps Lock held (the key arrives as `J`);
  Tiptap's own `Mod-B` covered that for the default only. The other
  `keys.*` have the same gap.
- A menu row arriving under a pointer at rest took the focus
  (`mouseenter` fires for it): a menu opened by ⇧F10 where the pointer
  lay started on the wrong row. Rows now take the focus on `mousemove`
  (ui/context-menu.ts); the suggestion menus (`ui/suggestion-menu.ts`)
  and the toolbar's list were not looked at for the same.
- The block menu, the comment menus and the file tree's row menu still
  pass characters for their rows' icons ("H1", "•", "✕", "❝"): the drawn
  family (`MENU_ICONS`) is the selection menu's alone, as asked.
- `codeblock-shadow.test.ts`, "keeps the fence's code when its stand-in's
  write fails once / always": both fail on the base
  (`agent/icanhaz-2026-11-13` at 96f8b047, run alone): the stand-in is
  not written again after the failed write (the store never takes the
  save; `failed` stays 1). Not this item's; `pnpm test:run` stops before
  its node suite because of them (`&&`).
- The scenarios `accept-tc-nested-kind-by-mouse` and
  `accept-tc-nested-kind-neighbours` (accept-text-and-chrome) ask the
  *block* menu for "Nested list to …" rows, which m8 C3 moved to the
  selection menu: they fail in both engines (the menus they log are the
  block menu's, which this item did not change). Stale since m8; not
  rewritten here.
- The save key's handler (`matchesKey(keys.save)`, filesystem.ts, on the
  document in capture) also takes ⇧⌘S when the letter arrives as `s`
  (Caps Lock with Shift, or a synthetic key): prosemirror-keymap tries a
  Shift-held letter without its Shift. It prevents the default, and
  ProseMirror ignores a prevented key, so strikethrough's key does
  nothing then. With the letter as `S` (a keyboard's) it strikes.

## Mission 10, item 1 (found on the way)

- A tab's field (the toolbar's, in a workspace) does not select its text
  when pressed: typing after a press lands in the middle of the name
  ("Setb.mdtings"). A browser's address bar selects all on the first
  press; the field could.
- Tab in a `ContextMenu` prevents the key's default (context-menu.ts), so
  "Tab closes the menu and moves on" is two presses: the first closes it
  (the app's menu puts the focus on its button), the second moves on.
- The demo's `src/index.css` is Vite's template: `button:focus { outline:
  4px auto -webkit-focus-ring-color }` rings every focused button of the
  page, the chrome's included unless a rule says otherwise (the menu's
  button and the settings page's controls now do). Other chrome buttons
  in the demo still take that ring on a pointer press.
- The Commands list an editor's actions before the toolbar's own, so
  "Open settings" (the page) now comes before "Settings" (the field's
  settings mode) for the query `settings` (palette.test.ts follows).
- Reset on the settings page shows for a value chosen in *any* scope and
  unsets it in the scope being edited: a choice made in another scope
  stays, and so does the arrow. The config has no "chosen in this scope".
- `docs/agent-2026-11-13/designs-9/capture/lib.mjs` (mission 9's capture)
  still presses `.theme-toggle` to set the theme: it cannot be run again
  as it is. `pane-bar.test.ts` draws a `.theme-toggle` of its own as a
  stand-in for a host's control (a fixture, left).
- A workspace's editors each keep a `Config` over the same files; a
  write through one reaches the others only by the files' watch (none in
  a vault opened with `watch: false`). `workspace.settings` reloads them
  after its own writes; a write made straight through `settingsOf(editor)`
  (the panel's switches, the toolbar's settings mode) still waits for the
  watch.
- `codeblock`'s `ToolbarCore.setFilePath` gained a third argument (a
  title's glyph): its `dist` must be rebuilt (`npx tsc` there) before the
  editor is.

## Mission 10, item 6's fix round (found on the way)

- A doodle's file cannot be renamed while its note is live (refused, with
  words): the name travels in the note's document and the writer writes
  the files, so the rename would have to go through both.
- The selection menu's rows are matched by their whole text in places
  (`link-menu.test.ts` was; scenarios use `hasText` regexes): a row's text
  now ends in its key ("Link ✓Ctrl+K").
- `openFileEffect` is exported from codeblock (the doodle's rename
  dispatches it): its `dist` must be rebuilt before the editor.
- The lettered list's icon is a capital A (a small a's bowl closes into
  a blob at 16px), though the lists are lettered a, b, c.

## Mission 10, item 4 (found on the way)

- The rail stands at the pane's start edge beside a file shown as code
  (its row has no centring spacers) and centred with the note beside a
  note. With the tabs in the bar and the file tree open, the tree steps
  sideways between a note's tab and a code file's (40px in a 1400px
  window, more in a wider one). Item 4 pins the rail only while it lists
  the tabs.
- `WorkspacePane.editor` makes the pane's first view when read before
  the pane has shown a tab (`keyOf(pane, …)` reads it): asking for a key
  makes an editor. Nothing breaks today; it cost item 4 a round (a
  toolbar made before its pane's side list was registered).
- A new tab's field opens its list at once, at the tab's place in the
  strip: with the tabs in the bar it covers the top of the side panel
  (the outline's first rows) until a file is chosen or Escape.
- `layout.sidePanel` has the launch artefact `layout.tabs` had: the
  settings are read about 450ms after the first frame (the demo), so a
  window left with its panel hidden opens with it shown, then hides it.
  The tabs now take a host's copy (`WorkspaceOptions.tabsPlacement`);
  the panel's wish has none.
- The outline keeps its lit entry in view by scrolling the rail
  (`keepInView`, sidebar.ts) and counts the rail's whole box as the
  view: anything pinned at the rail's top (the tabs' list) covers the
  entry it has just brought to the top edge. Item 4 takes the list's
  height off the frame there.
- Inter is not installed on this VM: every shot of the chrome's 13px
  face is the system's sans-serif (DejaVu), wider than Inter. Names are
  cut a little earlier in the shots than on a machine with the face.
- The strip's tabs cannot be reordered by drag (README's TODO stands);
  only the side list can.
- The outline's `keepInView` loses a race with itself: the note jumped
  (a link followed, a search hit) while the rail is still scrolling
  smoothly to an earlier lit entry leaves the rail where that scroll was
  going, the new lit entry out of view (measured in a 420px pane: the
  note sent from its end to its twelfth section, the rail stayed at its
  end). With the tabs in the bar too.
- eznote's browser suite (`vitest.browser.config.ts`) pre-bundles
  `@joinezco/markdown-editor` (`optimizeDeps.include`), and Vite keys
  that bundle by the lockfile and the config, not by the package's
  `dist`: after `pnpm build` in the editor the suite still ran the
  editor as it was when the bundle was made (a workspace option added
  since was ignored, with no error). `rm -rf node_modules/.vite` in
  `src/apps/eznote` before `test:all` after any change to the editor.
- The scenario `tabs-mod-enter-opens-in-a-new-tab` (accept-tabs-splits)
  fails now and then in Chromium ("waited 10000 ms for example.ts in the
  shown tab", its second step, Enter on a code file in the field): 1 run
  in 12 against the base's server and 1 in 12 against this branch's,
  run alternately on a loaded machine; never seen in Firefox.

## Mission 10, item 1's fix round (found on the way)

- A host that opens a file into an empty tab while that tab's field has
  the focus (`workspace.open(path)` right after the workspace is made)
  left the field empty with its list open over the note. Fixed in
  `follow()` (the field is rested, the note takes the focus); found
  because item 1's "rest" shots were taken that way.
- The settings page's ground is tinted in light only. In dark the ink
  at 2.5% over the note's ground lands within two levels of the cards'
  surface (#232323 against #252525) and the cards stop reading as
  cards, so dark keeps the note's ground under them.
- The settings tab's editor has no note, so its outline is always empty;
  the row still kept the side panel's 220px for it (the reserve that
  stops a note jumping when its headings come and go). The outline's
  panel is not drawn beside the page now. In a single editor (no tabs)
  the page stands over a note that has an outline: that outline is
  hidden with the note while the page is shown.
- `editor.font` is a CSS font-family list, and the page's four named
  faces are written as lists (`ui-serif, Georgia, serif`). A list that
  differs by a space or a quote from a named one shows as Custom: the
  match is by the exact string.
- The settings page's pop-ups are the platform's `<select>`: their open
  list is the browser's own window and is in no page's shot, and in
  dark Chromium on Linux draws that list with its own colours.
- The Shortcuts section is still read-only (a key recorder is a TODO in
  settings-page.ts); its one row sends the reader to the settings file
  with an example line.
- The menu's Escape gives the focus to the menu's button (as a menu
  button should), and a script's focus after a key is `:focus-visible`:
  the button wears its ring until the next press elsewhere. Intended,
  but eznote's shots had to blur it to show the row at rest.
- A menu row chosen with the pointer returns the focus to where it was
  before the menu opened only for the rows that change what is around
  the note (the side panel, the tabs' place). When nothing held the
  focus before (a fresh window, nothing clicked yet) it goes to the
  button, which the workspace now counts as its own for its keys.

## Mission 10, the host review m118 (found on the way)

- A workspace's settings write went through the focused pane's shown
  editor whatever tab had the settings file open as code (finding 3).
  Fixed for one such tab; the same file open as code in two tabs still
  has the second take the write in by the files' watch, unchecked
  against its own unsaved lines (a TODO in `writerFor`, workspace.ts).
- The toolbar's settings mode (`settings/` in the field) has its own
  Reset per row; it was not looked at for finding 5's fault (a value
  held in another scope than the one edited).
- A write to a scope under one that already holds the setting is still
  made, and the row says the more particular scope's choice is the one
  used. The control shows the merged value, so on a page set to
  "Everywhere" a switch pressed goes back by itself: explained by the
  row's line, but still odd to see.
- eznote's theme migration is once per install, into the first vault
  opened after the upgrade; any other vault of that install starts at
  Auto. A vault opened read-only migrates nothing and leaves the marker
  unset. The app's own logic for it (`src/lib/theme.ts`) is tested over
  a workspace in the browser, not in the Tauri window.
- The first paint is still the app-wide copy: a vault whose theme
  differs from the last one painted shows the other for the moment its
  settings take to read.
- The doodle's rename with the editor showing another note by the time
  the move ends leaves the note it left naming the old file (a TODO in
  codeblock.ts); renaming while live is still refused.
- `openVault`'s `services` wins over a `files` option given beside it
  (test/utils/editors.ts spreads the service after `rest`): a test that
  gives its own file operations must leave `files` out of `services`.
- With the link index wired, a code block's rename goes through
  `index.rename`, not the file system's `rename`: a test that patches
  `fs.rename` to watch a move sees nothing.

## Mission 10, item 2's fix round (found on the way)

- `2-composer.mjs` (and any capture script that pressed the demo's theme
  switch) stopped at its first page once item 1 took the switch out of
  the title bar: `getByRole('radio', { name: 'Dark' })` waits for ever.
  It now follows the context's colour scheme, as `6-lib.mjs` does.
- A composer's text taller than its `max-height` (40vh; 30vh in a reply)
  scrolls inside the field, and the button stays at the field's corner:
  scrolled up from its end, a line of the text passes under the button
  (the room that keeps text clear of it is at the last line's end).
- At two device pixels a pixel the avatar's initials sit high in their
  disc (seen in a `--scale 2` shot of the composer and of a thread; at
  1x they are centred). Not measured, not this round's.
- The floating card's edit of the demo's own reply ("And the version log
  keeps its history.") has under 28px to spare on its one line, so in
  `2-edit-*` its last word is on a second line beside Save: the one
  place an edit's text does not wrap as the comment did.
- A held key in a vitest browser test: `userEvent.keyboard('{Backspace>8/}')`
  is eight `keyboard.down` with no release, which Chromium delivers as
  trusted keydowns with `repeat` set on all but the first. Two calls
  with `{Backspace>}` are not a hold: the driver releases a key that is
  down before pressing it again (`@vitest/browser-playwright`,
  `keyboardImplementation`), so the second is a press of its own. The
  driver's repeats arrive back to back, faster than a frame: what a
  repeat does after a focus change that lands a frame later (the note
  taking the focus from a closed composer) is not reached by them.
- In a composer (seen in the demo's; the note was not tried) a list
  marker becomes its block only once a character follows it: "- " alone stays a paragraph reading
  "- ", "- a" is a bullet. An empty bullet is reached by typing a
  character and taking it back. "# " alone does make a heading.
- Taking a marker back in a composer leaves two blank paragraphs (the
  item's line and the trailing line the editor keeps after a list or a
  heading): the field is two lines tall with no placeholder until the
  next Backspace clears them.
- `comments-3-acc-4-menus` in Firefox fails about every other run alone
  on a loaded machine, at "neighbour: the panel's card, its chevron,
  walked with the arrow keys" (the chevron pressed right after the card
  is looked at opens no menu within 3 s): 5 of 10 against the base's
  server and 6 of 10 against this branch's, run alternately. In the
  whole `--grep comments` run it failed once in five. Not traced.
- Across five whole `--grep comments` runs (218 scenarios, both
  engines) on a machine with a load of 7 to 30, none to four scenarios
  failed each time and never the same set: `cm2-critic-nested-by-keyboard` (Chromium, twice; above),
  `accept-cm-2-reply-markdown-react-keys` (Firefox, twice; above),
  and once each `accept-c2-1-reply-react-nested`,
  `c1-critic-unshared-note-comment-stays-home`,
  `c1-not-live-comment-replicates`, `comments-3-acc-7an-long` (Firefox)
  and `final-m5-comments-3-7e-react` (Chromium). Each of the last five
  passed twice alone.

## Mission 10, item 5 (found on the way)

- The whole Chromium scenario suite is 831 cases here (the brief says
  about 285) and takes about 75 minutes at the runner's two workers. A
  background shell's hour limit killed the first "before" run at 681;
  the other 150 were run through a hand-made `report.json` and
  `--rerun`. The runner has no way to say "these names" or "from here
  on" short of that; a long run belongs under `systemd-run`.
- An editor's share state (`ShareStorage`: the shares it made or
  joined, their replication, the live session) is the editor's own, and
  a workspace makes an editor per tab over one device and transport.
  The demo holds that together from outside (`sharesInTabs`); what it
  cannot reach: a second tab on a shared note does not show it as
  shared, and "Share this note…" there makes a second share of the
  note. Share state kept per vault and device, with editors as views of
  it, would make both right, for eznote's workspace as for the demo's.
- With sharing on, the front matter's `assignId` gives every note
  opened without an `id:` one, as an edit that autosave writes. Sharing
  is the demo's default now, so its plain page writes an id into each
  note it opens. Assigning it when a note is shared or goes live
  (live mode already does at its start) would need an option of the
  front matter's, and a join that cannot race the sharer's assignment.
- `persistence.options.fs` is not the vault's filesystem but a wrapper
  each editor makes: two editors on one vault cannot be told to show
  the same file by comparing it (the demo compares the path and whose
  files they are).
- A tab made read-only because its note is live in another says so
  once, as the toolbar's status line, which the next key or click in
  the field puts away; after that nothing in the tab says why it takes
  no typing.
- The scenario harness reseeds the demo's notes on every load
  (`seedsAfresh`), a reload included: a scenario that reloads and must
  find what was typed opens a context of its own (`t.newContext()`).
- `accept-pl-codeblock-snapshot-shows-progress` and
  `accept-pl-codeblock-bad-snapshot` open the codeblock demo on port
  5224 and fail at once when it is not running (before and after
  item 5 alike).
- The lead's `3-sidepanel.mjs` opens `?tabs` by default: since item 5
  that is the workspace with sharing (the header says so, and the note
  gets an `id:`); `?tabs&nopeer` is the page it was shot on.
- A live share taken over by another editor of the same device (a
  workspace's tab closed, the tab showing the note opening the share
  again and going live): on the demo page the peer and the new tab
  write to each other again within seconds (`defaults-share-in-tabs`,
  6 runs in each engine on the final tree, 6 more in each with the
  experiment below in place, none failing). In `sharing.test.ts`'s
  harness, where the tab is closed by a bare `editor.destroy()` and the
  next session starts in the same turn, they had no live connection
  (`people()` empty on both, the share's sync connected) for 12 s in
  about half the runs and for 30 s in about one in six, always with the
  peer's key the lower of the two. Stopping live properly before the
  close did not change it; saying goodbye before `session.destroy()` in
  live mode's `onDestroy`, and clearing `storage.session` there, did
  not either (both tried and taken back). Not understood.
- Live mode's `onDestroy` destroys the session and only then posts its
  goodbye (`teardown`), and leaves `storage.session` set, so the
  transport's acceptor for the share's live channel still asks a
  destroyed editor's `takeFor` until another editor takes it over.
  `stop()` says goodbye first and clears both. Not shown to matter
  (above), but the two paths differ.
- A scenario that builds its own address (`${t.url}${query}`,
  `storage.scenario.mjs`) bypasses `t.address`: making `t.url` anything
  but the server's bare address breaks it quietly (the query glued
  after another, `?storage=` ignored, and the default store happened to
  be the one asked for in three of four cases).

## Mission 10, item 4's fix round (found on the way)

- With the list of tabs in the panel and the file tree open, the tree's
  open file is still the accent's solid fill: a second strong mark under
  the shown tab's, as the outline's current heading was. The round's
  decision names the outline alone; the tree was left.
- The tokens have no darker step of the accent that holds in both
  themes (`--ezco-mde-link-color-hover` is darker than the accent in
  light, 5.2:1 under white, and lighter in dark). The shown tab's white
  name on the accent stays 3.4:1 in light and 2.9:1 in dark.
- With the tabs in the panel the bar's title stands on the note's text
  column; beside a file shown as code there is no such column and the
  title stands where the panel ends, so it must step sideways between a
  note's tab and a code file's (by the rule; not shot or measured).
- Headless Chromium draws no scroll thumb (overlay scrollbars): the
  list's thumb on hover is in the styles and in no shot.

## Mission 10, item 1's polish (found on the way)

- The writers' hues `--ezco-mde-author-3…5` are mixed with the ink, so
  in dark they are pale: no ground for a white glyph (under 3:1). And
  `--ezco-mde-author-0` is the accent itself. The settings sidebar's
  tiles use the accent, hue 0 darkened, hue 1, the suggestions' green,
  the comments' amber, and two mixes of the accent (with the green, with
  the danger red) instead of hues 2 to 5.
- A label's bold width kept by a hidden bold copy in generated content
  (`::after { content: attr(data-label) }`, no height, hidden) made
  every test's press on a settings section time out (the browser
  provider's locator for the button no longer found it actionable), and
  a reader of names may be given the copy too. The width is measured in
  script instead (`reserve`, settings-page.ts).
- A platform `<select>` is as wide as its longest choice. With the
  scopes' meanings in the choices, "Apply changes to" was 350px wide at
  rest. They are spelled out only while the pop-up has the focus, its
  width held; the open list itself is the browser's and is in no shot,
  so how it draws the longer words was not seen.
- Under 720px the settings page has no title, and the pills' row is as
  wide as the cards' column (644px with the scroller's 2px each side).
  A single editor's Done button keeps the head's row there.
- The app menu finds the window's title row by the pane head its button
  stands in (`.ezco-mde-pane-head` of its workspace containing the
  button's box). A host that puts the button over a row that is not a
  pane's head gets the old place: 6px under the button.
- The app menu's button at rest is 85% of the row tint and at hover
  100%: the hover is a small step now.
- `embed-keys.test.ts` failed one case in two of five runs here (once
  "Backspace at the start of the block below selects the card" in a
  whole run, once "Delete on its selected card … the undo brings it
  back" run with one other file), and passed three times alone. Nothing
  of this pass touches the players.

## Mission 10, the lead (found on the way)

- Typing `settings.md` in the tab's field enters the settings mode
  ("settings/s.md"): a file whose name begins "settings" cannot be
  searched for by its name's start. The first `settings/` shows only
  the scope's row for 1.5 to 3 s.
- The whole scenario suite is 831 scenarios in Chromium now and took
  75 to 85 minutes with three builders on the machine (a load of 20 to
  40, at which eight `accept-live-components` cases fail that pass
  alone). CI's time for it was not looked at.
- The capture scripts under `docs/agent-2026-11-13/shots-10/` write to
  `/work/handoff/shots-10` by default: run as the record's lines first
  had them, they overwrite the hand-off's pictures (give `--out`).
- A capture script written on one builder's base can stop working when
  another item lands (item 5's pressed the theme switch item 1
  removed): only running every script from one tip showed it.
- In a single editor (no workspace) `keys.sidePanel` is heard only with
  the focus in the note or on the panel's button; the workspace takes
  it from anywhere in its element or with the focus on nothing.
- With the file tree open under the side list of tabs, the tree's open
  file is still a solid accent fill under the shown tab's: two strong
  marks again (the operator's word named the outline alone).
- White on the accent is 3.4:1 in light and 2.9:1 in dark (mission 9
  measured it too): the shown tab in the side list, the outline's
  current heading with the tabs in the bar, a menu's chosen row.
- `AGENTS.md` at the repository's root is untracked (it was at the
  mission's start; left as found).
- The scenario `tabs-2-accept-a-tab-is-kept` is marked `open` and
  passes in both engines (the final pass): the marker can go.
- Ctrl+Enter on the field's "Create new file" row opens the file in
  the same tab, not a new one (the final pass; older than mission 10).
- Whole Chromium runs on the final tip failed 3, 3, 4, 5 and (loaded)
  6 and 7 cases: always the two `codeblock-shadow` and a
  `live/components` fence case, plus one-offs that pass alone
  (`history` "opens by its key", `own-line-keys` "two players",
  `callout` "draws the kind's icon", `emoji-picker` "opens a searchable
  grid"). `live/components -t fence` alone failed 1 run in 3.
- The base's own whole Chromium runs (`96f8b047`'s sources, a quiet
  machine, 2026-11-25): 4 failed of 1,384, then 5 of 1,384: the two
  `codeblock-shadow`, and one-offs in `history` ("opens by its key"),
  `embed-keys` (one, then two cases) and `code-tabs`. The suite has a
  floor of flaky cases that mission 9's "3 failed" did not show.

## Mission 11, C (found on the way)

- eznote, WebKitGTK: on a note's first open the gutter's glyph for the
  block after a terminal is not placed again when the terminal's box
  takes its height (the `ResizeObserver` on the note's element did not
  bring an icon pass). On the base the last paragraph's mark is simply
  missing in that state (`C-eznote-reopened-before.png`). The terminal
  now nudges with an empty transaction; any other block that grows
  after load without a transaction (an image, a player) may show the
  same. Not seen in Chromium.
- eznote's main window hides on close and the app stays resident
  (`lib.rs`, `CloseRequested`): there is no quit the page hears, so
  nothing can be flushed "on quit" but by `visibilitychange`. A real
  quit (the session ending, a kill) tears the page down mid-write.
- `appearance.theme: dark` written to `.settings/global.yaml` of a
  fresh vault before eznote's first start is not applied (the window
  stays light under Xvfb); the app's own copy in `localStorage` seems
  to win. Not looked into: C's eznote shots are light only.
- A terminal's view is reused by ProseMirror for another note's
  unnamed terminal fence on a load: a node *equal* to the old one keeps
  its view with no `update` call at all, so before mission 11 the shell
  of note A kept running in note B's block. (This entry first said the
  first build fixed it by comparing the note's path in `update`; it did
  not, `update` was never called. Fixed in the fix round: the note's
  path rides on terminal fences as a decoration.) Other node views that
  keep state per note and compare in `update` may have the same hole.
- `xterm.js` 5.5 `registerDecoration` needs `allowProposedApi`, and
  shows a decoration only while the decoration's own first row is on
  screen (a tall one vanishes when its top scrolls out).
- xterm's `translateToString(true)` trims only cells never written: a
  prompt's trailing space stays.
- The settings page's layout test counted the Notes section's cards
  (3): any new card there moves it.
- Live mode and coverage (`live/coverage.ts`): the terminal's naming of
  its fence is a plain transaction of this replica (an "own" act). It
  changes an attribute only; whether that should name or taint a share
  part was not examined.

## Mission 11, A (found on the way)

- The real eznote window opens a note scrolled: the first heading
  stands half under the title row at launch (Xvfb with openbox and the
  headless sway alike, on the base's binary too; `A2-eznote-*`). The
  browser harness does not show it. Not looked into.
- Under the headless sway the app needs GNOME's desktop schemas
  (`GSETTINGS_SCHEMA_DIR` at `gsettings-desktop-schemas`): without
  `org.gnome.desktop.interface` GTK on Wayland drew the page with every
  font at WebKit's minimum size and no side panel. Mission 9's `case.sh`
  pointed at a `schemas` directory that was not kept.
- No pointer or key reaches the app under the headless sway, so the
  settings page cannot be opened there: its real-window shots are
  Xvfb's (`client`, `plain`). `system` was not shot in the real window.
- A menu's rows are still a 1.3 line of 13px (16.9px, rows of 30.9px):
  the half-leading Chromium floors there puts a row's label about a
  pixel over its middle, as it did in the side panel's rows (fixed in
  A6 with whole 17px lines). The menus were outside A6's sweep.
- The outline's top-level entries are weight 600 at rest and when
  current alike (`.ezco-mde-sidebar-link[data-level="1"]`): a level's
  weight, not a state's, so A5 left it; in a note with one H1 the
  outline's first row is the only bold thing in the side panel.
- The block menu mixes two icon families since A3 and A4: the folds and
  their rows are the selection menu's drawn icons, its other rows
  characters (`"`, `!`, `❝`, `▸`, `✕`).
- A mark's or Quote's "on" state in the selection menu is " ✓" added to
  the label's text, not `aria-checked`; the folds' rows are
  `menuitemradio`s with the menus' check element. Two ways to say
  "checked" in one menu.
- With the tabs in the side panel the toolbar's field is clipped away at
  rest but keeps its value (the path): a reader of the accessibility
  tree is still told the note's name in the bar.
- The palette's fold ("Turn nested list into…") replaces the list with
  its kinds; it is not a second list beside the first, as a menu's fold
  is. codeblock's toolbar has one list.
- A pane's tabs and a code window's tabs are two looks now: the pane's
  are boxes on the row's centre line (A6), a fence's still stand on its
  bar's floor, the shown one joined to the code.
- eznote's macOS `trafficLightPosition` is `y: 19` by arithmetic from
  the old line's 22; not seen on a Mac.
- The tab's field still does not select its text when pressed (mission
  10 noted it): pressed from the search pill, typing lands after the
  path (`A2-bar-side-tabs-*-typed-after.png` shows "Orchard
  plan.mdprune").
- Two side panels stand side by side when the settings tab is shown
  with the tabs in the panel: the tab list's column and the settings
  sidebar, each with its hairline.
- `A.mjs`'s menu clips run past the window's bottom edge where a menu
  opens low in the note (the page's grey shows under it).

## Mission 11, D (found on the way)

- **A daemon fault, not fixed in D** (the design's attack, 3d):
  `applications.register` from an anonymous caller on loopback TCP goes
  straight to the tray's prompt; only an iroh peer is gated
  (`src/apps/icanhaz/broker/src/applications.rs`, `register`, the gate
  on `cx.peer()` at about line 2079). Another local account can so
  register an application's name first, with a fingerprint nobody can
  check; the real application is then `not-authorized`.
- **A daemon and web-client fault, not fixed in D** (3b): a pairing
  secret is kept per origin, not per daemon
  (`src/apps/icanhaz/web/src/wrpc.ts`, `PAIR_KEY`, about lines 511-513)
  and presented to whatever answers on the port (`requestGrant`, about
  591-596); replayed with a forged `Origin` it skips consent
  (`src/apps/icanhaz/broker/src/broker.rs`, `consent_and_issue`, about
  4425-4448). The SDK's page route stores and presents none.
- On loopback any program can claim any `Origin` (the header is refused
  only from another machine: `src/apps/icanhaz/host/src/serve.rs`, about
  1094-1123): an approved host is whatever claims its name.
- `icanhazd` with `ICANHAZ_DATA_DIR` keeps its host list in memory
  (`Hosts::shared()`, `host/src/bin/icanhazd.rs` about line 133) and
  ignores `ICANHAZ_HOSTS`: such a daemon holds no origin to a list.
- The files' rights are coarse at the daemon: any of write, create,
  delete is read-write (`host/src/workspace.rs`, about 62-66), `watch`
  does not look at the watch right (`host/src/watch.rs`), and only a
  request's first root is used.
- A daemon tells where its files are only through a files' grant
  (`workspace.root-path`): an application that must know the root
  before it asks for a folder under it pays a prompt for a read-only
  glance. The install record beside the socket could say it.
- A `terminal` session cannot be given a working directory, and a
  session whose grant is revoked ends as a shell's exit does (the
  output stream ends): the client cannot say "revoked" in the block.
- `not-authorized` means four things at the broker (an origin not on
  the host list, a name held by another key, an unknown token, a
  consent set to approve one application only); a client tells them
  apart only by where it stood when it asked.
- `@joinezco/icanhaz-web`'s `build` script ran `vite build` with no
  `index.html` and could not pass; nothing ran it until eznote depended
  on the package (turbo's `eznote^...`). It is `tsc` now.
- `@joinezco/icanhaz-web`'s `editorInference` dropped the stream's
  kind-2 (error) frame, so a failed completion read as an empty answer,
  and no streaming session heard its call close: a terminal or a
  completion waited for ever on a daemon that had gone (fixed in D).
- `wit-gen.mjs` regenerates anonymous codec ids when the WIT has grown
  since a binding was generated: a regenerated file's diff is mostly
  renumbering.
- The client crate's session refusals carry no type for "the human
  refused" against "not-authorized" (`session.rs`, `denied_text`): an
  application tells them apart by the sentence.
- A stale `icanhazd.sock` (and store) from 2026-11-14 is in `/root/.icanhaz`
  on this VM: a program that probes the user's daemon finds a socket
  nobody serves.
- Under Xvfb, with the selection menu's prose panel open, a terminal
  block under it is drawn blank until the panel goes.
- The demo with sharing on (its default) over a host whose writes fail:
  the daemon killed under the page, a sentence typed, and six seconds
  later `persistence.unsaved()` is false and no file call had failed
  through the host's files (with `?nopeer` the same steps fail the save
  and say so). The share's path does not surface a failed write; the
  demo on a daemon runs without sharing for it.
- The tray's consent card offers "expires: 1 hour" and "remember this
  site" for an application's request too, whose grants last until
  revoked whatever is chosen there.
- A terminal the daemon starts under the tray shows its prompt's escapes
  as text (`\[\][\[\]root@nixos:~]#\[\]`): the shell it starts does
  not read the prompt as the login shell would.
- Opening a vault through the daemon costs about 6 ms a note against
  Tauri's 1 (three calls a read, sequential, each through eznote's IPC
  and the socket): 2,000 notes take over ten seconds. One call that
  reads a file whole, or the vault's first walk in parallel, would mend
  it.
- (D's fix round; left as they are.) **N7**: a grant narrowed
  at the tray no longer has every right `covers` wants, so eznote asks
  for the files again at each start. **N8**: the demo keeps its choice
  in `localStorage`; another server on that port could set it, and the
  next load connects with no press (to loopback only; consent is still
  at the tray). **N10**: the SDK with the daemon's client is 41 KB
  minified (14.6 KB gzipped) in a shell that never meets a daemon; a
  dynamic import after the probe would drop it (a TODO).
- A failed save left a note marked saved: `dirty` was cleared when a
  save set out and never put back (`filesystem.ts`), for any
  filesystem, not only a host's. Fixed in D's fix round (F1).
- The WebSocket upgrade under `icanhaz-client`'s session has no bound of
  its own: a socket that accepts and says nothing holds `establish` for
  ever. eznote asks for the upgrade first, within two seconds.
- `icanhazd` asked to stop (SIGTERM) with an application's session
  attached did not exit within a minute in a test; the harness kills it
  after three seconds.
- The broker answers `user-rejected` for a prompt nobody answered in
  two minutes: a client cannot tell that from a person saying no unless
  it ends its own wait first.
- Tauri gives a window its fs scope as a capability when the window is
  made (`windows.rs`, `add_capability`) and has no way to take one back:
  an eznote window on the icanhaz host keeps the fs plugin over its
  vault's folder, so a files' grant revoked at the tray does not stop a
  script in that page from writing there. Holding it would take eznote's
  own file commands (checked per window) in place of the fs plugin.
- eznote's host choice is kept in the page's `localStorage`: a script
  in the page can write another and reload, and the next page lands on
  that host (whole, and said on the host's line). A choice kept by the
  Rust side and changed through a native question would close it.
- A page cannot ask the daemon to prove who it is: `applications.hello`
  (signed over the connection) is refused to a connection with an
  `Origin`, and `broker.identity()` is unsigned. The SDK's page route
  uses `broker.certify` on a grant with a nonce in the clause as its
  challenge, which proves the key but not the connection: a relay to a
  running daemon passes. A `broker.prove(nonce)` for pages, signed over
  the nonce and the connection's address pair, would close it.
- The SDK's tests against a real daemon run in Node, and Node's
  WebSocket is not a browser's: the page transport's hang after a
  daemon's death (fixed in D's second round) was invisible to them.
  The daemon-killed case has no browser test, only sockets driven by
  hand and the demo's picture; `icanhaz/web`'s browser suite starts a
  daemon and could kill one.
- `icanhaz/web`'s browser suite is in no gate and has a failing case
  at the mission tip: `inference-editor.browser.test.ts`, "rewrites a
  selection in the editor with the answer", times out (the same before
  and after D's second round; its other case, an answer streamed
  through the daemon, passes). The file also fails to import now and
  then when it is the first to load the editor (Vite optimizing its
  dependencies again mid-run).
- In the demo's terminal pictures (`D-demo-terminal-*`) the daemon's
  jailed shell prints its prompt's `\[` and `\]` literally
  (`\[\]root@nixos:~]#\[\]`): this VM's `PS1` has bash's non-printing
  markers, and the shell the jail starts does not read the prompt as
  the login bash would. Not the SDK's; the terminal shows what it is
  sent.
- Two builders' capture scripts used the X display `:14` at once (D's
  Xvfb, another worktree's eznote windows on it): pointer and keys went
  to whichever window was on top. Each capture should start a display
  of its own and say its number.
- The capture scripts press at fixed places (`D-eznote.sh`: the
  settings' "Advanced" row moved when the list was restyled and the
  picture showed "Appearance" without anything failing).
- WebKit reports a page load's start while the page that is going can
  still run script and send commands: any per-page state reset at
  `PageLoadEvent::Started` can be claimed by the old page. eznote's
  window host stays "loading" (everything refused) until `Finished`.

## Mission 11, B (found on the way)

- `lines` draws its hairlines in two inks that differ by a shade in dark
  (`--ezco-mde-context-menu-border`, `rgba(245,245,245,0.16)`;
  `--ezco-mde-divider`, `rgba(255,255,255,0.14)`) with no pattern to
  which component uses which: embeds, the composer's well and the side
  panel's sections the soft one, everything else the other. B kept both
  so `lines` would not change (`--ezco-mde-line-section`,
  `--ezco-mde-line-frame`); one ink would drop two tokens.
- A code window's list (codeblock's `.cm-search-separator`) draws its
  rule in a third ink (`--cm-search-result-color` at 18%), and the list
  of a pane's bar in the editor's hairline: the same list, two rules.
- Keys typed in the frame or two after a reply's field is pressed are
  lost: the field becomes an editor after the press, and "Thanks." came
  out "ks." in a capture that typed at once. A person is slower than a
  script, but not by much on a loaded machine.
- A key pressed while the bar's list is still filling is lost too
  (ArrowDown right after ⌘P chose the first row in one run, the second
  in the next).
- `data-tab-hidden` is on every fence of a group (`"true"` or `"false"`),
  so `:not([data-tab-hidden])` matches none of them: a script or test
  that means "the shown block" wants `:not([data-tab-hidden="true"])`.
- The unread ring on a comment's avatar is knocked out in
  `--ezco-mde-context-menu-bg` whatever the card it is on: on a panel
  card (the note's ground) the 2px gap is the menus' surface, visible in
  dark.
- The emoji picker's grid is mostly empty boxes on this VM (no colour
  emoji face installed): the shots of it show the picker's chrome, not
  its emoji.
- `console.log` from a browser test is not shown by the suite's
  reporter: a value wanted while debugging has to be thrown.
- The library has no print style sheet: a printed page is the window
  as drawn, chrome and all, in either design.
- `git checkout <commit> -- <paths>` stages what it checks out: a
  script that swaps a base tree's sources in for a comparison needs an
  index of its own (`GIT_INDEX_FILE`), or the next commit takes them.
- Where "+" comes to rest in a pane's bar after a switch back to an
  earlier tab is one of two places, 43px apart, from run to run (the
  strip is as wide as its tabs in one, 43px wider in the other, on one
  tree and one design): the strip's measuring races the switch. Seen at
  1400px with three tabs, the first shown; never with the last shown.
- `side-tabs.test.ts`'s "thirty tabs: the section is no taller than 40%
  of the panel" fails when run alone (`-t`): 288px, which is 40% of the
  viewport, not of the panel; `--ezco-mde-rail-height` has not been
  measured yet when the case is the file's first. In the file's own
  order it passes.

- (fix round) One writer per terminal record is kept per page by the
  record's path alone: two vaults in one page holding copies of a note
  (`?peer=N`) share an owner. Keying by the vault's files needs an
  identity each editor's wrapped filesystem does not expose; not done.
- (fix round) The settings page is drawn again on events that are not a
  setting's (a row's own message was lost until it was kept outside the
  row: `deletedRecords`).
- (fix round) Two live peers each naming one unnamed terminal fence in
  the same moment: by reading, the CRDT keeps one link, the other
  peer's view adopts it if it has not written yet, else is made again
  (its shell ends) and its first record is an orphan. No scenario runs
  it.
- (fix round) `eznote`'s terminal commands took any session id from any
  window; they check the asking webview now. The fs plugin's scope is
  the other half (not looked at here): whether a link out of the vault
  is refused by the scope itself was not tried in the running app.

## Mission 11, A's fix round (found on the way)

- WebKit has no CSS `overflow-anchor`, so ProseMirror stands in for
  scroll anchoring there on every change that asks for no scroll
  (`storeScrollPos`, `resetScrollPos`), with no exception for a scroller
  at its top. `SteadyTop` covers the top. Anything else that changes a
  note above what is in view (a peer's edit, a block's card growing) is
  anchored in eznote by the view's stand-in and in Chromium by the
  engine: the two may differ in which element they hold on to.
- The real eznote window's opening scroll (noted above under "Mission
  11, A") is fixed by that; the block menu's two icon families and the
  outline's bold H1 are gone too.
- A menu's nested list is kept inside the viewport. The demo's "window"
  is a drawing inside the page, 20px in from the viewport's edge, so at
  700px a list flipped to the left stands past the drawing's edge
  (`A3-selection-h1-light-700`); in eznote the viewport is the window.
  Not changed.
- The editor's `pnpm typecheck` also checks `../icanhaz-sdk`, which
  reads the editor's types from its `dist`: after a rebase it reports
  `EditorHost`, `HostAction` and `HostState` missing until `pnpm build`
  has been run in the editor.
- The table's icons in the block menu (a row or a column with an arrow)
  are small drawings in the 16px box: clear side by side, slight alone.
- With "Text" marked in a paragraph's heading fold and a fold opening on
  its marked row, the first level is one ↓ from where the fold opens
  (the list goes round), not the row it opens on.

## Mission 11, E (found on the way)

- The web client's browser suite could not start on the base: its
  global setup ran `icanhaz capability publish` over `ws://`, which
  access round 3 made the operator's (fixed: over the publisher's
  socket). No gate runs that suite, so nothing noticed.
- With the setup fixed, `components.browser.test.ts` fails on a daemon
  built without item E as well ("lists the shipped passthrough":
  `expected undefined to be defined`): a page is shown shared
  components only, and the test still expects the shipped passthrough
  and the old refusal text ("local hosts"). `watch.browser.test.ts`
  passes and leaves an unhandled "transport closed" rejection from its
  own `close()`.
- The same setup runs `cargo build --bin icanhazd --bin icanhaz` from
  the repository root, which on this machine resolves one crate's
  features and rebuilds cel-cpp. Run here with a `cargo` shim that
  skips `build` (the binaries built with the whole crate set).
- `pnpm typecheck` in `src/apps/icanhaz/web` needs the editor's `dist`
  (`pnpm build` in `src/typescript/markdown-editor`) and says only
  "Cannot find module" without it.
- Nothing drives the daemon's WebTransport listener: no Rust test did
  (one does now, with the `wtransport` client), and no browser test
  passes `wt:` to `connect`.
- `ICANHAZ_BROWSERS=0` does not reach the WebTransport listener: when
  bound it serves a session with an `Origin` regardless.
- The WebTransport accept answers the CONNECT (`req.accept()`) before it
  decides who the caller is, so a refused caller sees a session open and
  then close, not a refusal.
- The tray's consent prompt offers "remember" for every page; it now
  takes effect only for a request that carried a pairing proof, and the
  prompt cannot tell the person which kind it is looking at.
- An approval's budget account is still keyed by origin, want and scope
  whenever the person chose "remember", also for a request that proved
  no key: a page of an older client that is approved again continues
  the counters of its earlier approval.
- `cargo add --dev libc` moved the lockfile's `libc` from 0.2.186 to
  0.2.191 (a rebuild of everything); the edge was added by hand.
- The tray cannot turn its TCP listeners off: `ICANHAZ_WS_BIND=none`
  is `icanhazd`'s; the tray would try to bind an address called `none`
  (and panics on `ICANHAZ_WT_BIND=none`). On a machine where a loopback
  peer cannot be placed (macOS) that leaves no way to run the tray
  without the two ports.
- The web client keeps one key per daemon identity it has met and
  never forgets one: a listener that names a new identity at every
  request grows the origin's IndexedDB by a key each time.
- A daemon restarted inside a proof's thirty seconds has forgotten
  which proofs it took: one used just before the restart would be
  taken once more (from the page's origin only).
- `/proc/net/tcp` reads an orphaned socket (closed by its process, not
  yet gone) as `uid 0, inode 0`: anything that reads owners there must
  not take that for root's.
- `Hosts` still imports its legacy JSON file; `Pairings::load` now only
  removes one. A daemon with no store (no data directory, no database)
  keeps pairings in memory, where it wrote the dotfile before.
- `docs/agent-2026-11-13/grants.md`'s table "Who may call what, by
  transport" (host review, before access round 3) still says anonymous
  local callers may `register`; the round-3 table under it is the
  current one, and now carries a paragraph for mission 11.
- (fix round) The vacated-port test against the real table passed once
  on the *old* lookup, run beside the WebTransport test, and failed as
  it should when run alone. Not explained: `/proc/net/udp` is walked a
  buffer at a time, and a row passed over while sockets come and go
  would read so (it fails closed); the lookup now looks again for a
  peer it did not find at all.
- (fix round) Chromium 153 refuses a WebTransport to loopback from a
  page whose own address it does not know
  (`ERR_BLOCKED_BY_LOCAL_NETWORK_ACCESS_CHECKS`): a page that Playwright
  fulfils from a route cannot open one; a page served from loopback can.
- (fix round) The `surface` consent page also shows "Approve &
  remember" for a request that proved no key.
- (fix 5) `check-icanhaz.sh` failed once in
  `a_real_daemon_answers_configuration_only_to_sessions_and_grants`: a
  local program's first call was reset, i.e. the daemon took this
  user's own loopback socket for a stranger's. Not reproduced. The
  lookup now counts a row the table shows twice as one socket; whether
  that was the cause is not known.
- (fix 5) Firefox 155's QUIC socket is bound and not connected, so on
  Linux its pages get no WebTransport from the daemon (they use the
  WebSocket).
- (fix 5) The tray's "remember this site" box is also off for an
  application's and a local program's prompts, where it never did
  anything; the line beside it speaks of pages.
- (host review 25) The consent page's owner rule is a second copy of
  the ports' (`approve.rs`, `this_users`): `serve::admit` lives in the
  host crate, above the broker's, so the page cannot call it.
- (host review 25) A stranger's share of streams (eight) and the
  handshake's deadline (ten seconds) have no test of their own.
- (host review 25) `check-icanhaz.sh` now fails for an ordinary user
  unless `ICANHAZ_ALLOW_ROOT_SKIP=1`; CI's workflow sets it. Anyone
  running the gate by hand as themselves meets the failure first.
- (host review 25) A page at a loopback origin whose development
  server is published from a container (root's listener) is never
  remembered: the daemon cannot tell that listener from another
  account's.
- (host review 25) The tray's line beside the greyed "remember" box
  says "only a page that proves its pairing key is remembered"; for a
  loopback origin whose port this user does not hold, the page did
  prove a key and the reason is the port.

- The host's screen (`@joinezco/icanhaz-sdk`, `screen.ts`) reads
  `--ezco-mde-text`, `--ezco-mde-muted`, `--ezco-mde-accent-contrast`
  and (until B's round) `--ezco-mde-border`: tokens nothing defines
  (the editor's are `--ezco-mde-fg`, `--ezco-mde-context-menu-item-color-muted`,
  `--ezco-mde-accent-fg`), so it is drawn in the system's colours
  (`CanvasText`, `GrayText`) whatever the theme set on the root says.
  B changed the one that drew a line; the three colours are as they
  were.
- A tab in a pane's bar or a code window had no keyboard focus ring in
  either design: codeblock's strip draws `:focus-visible` as `:hover`
  with `outline: none`. B added the accent's ring in the editor's
  scopes; a strip used outside the editor still has none.

- (fix round 2) `eznote --new-window <note>` handed to a running eznote
  opened no window: the single-instance plugin calls back on its bus
  thread, opening a window read GTK's decoration layout there, and GTK
  panics off its main thread (`gtk-0.18.2/src/auto/settings.rs:29: GTK
  may only be used from the main thread`; the second process then never
  exits). Seen under Xvfb with no desktop named and with
  `EZNOTE_DECORATIONS=system` alike, so likely on any Linux desktop.
  Fixed in C's second round (`decorations.rs`, `current_layout` asks on
  the main thread) because it stood in the way of the two-windows run;
  `scripts/test-cli.sh` was run after. Not looked for: other GTK calls
  reached from that thread (`on_layout_change` is set up at start, on
  the main thread).
- (fix round 2) Tauri's fs scope refuses any operation at a path that is
  a symlink whose target is relative (`forbidden path`): `exists`,
  `rename` onto it, `remove`. Safe for terminal records; it also means
  a linked note inside the vault cannot be renamed or deleted from the
  app (`ext.md -> ../outside/x.md` in the CLI test's vault).

- A typed `---` is drawn 2px and near-white in dark, the loudest stroke
  on a page (both designs; the second reader, B). In the side panel the
  "+" beside "comments" stands 8px over its row. On the chosen row of a
  code window's list the file's icon is not drawn. (All in both designs,
  none of them B's.)

## Mission 11, the lead (found on the way)

- Every `dev` call on a changed `/work/mono` tree copies the repository
  into the nix store and nothing roots the copies: 279 dead `-source`
  paths held 57 GB at hour 1, 7 GB more two hours later. The disk fell
  to 16 GB free while two builders compiled.
  `nix-store --gc --print-dead | grep -- '-source$' | xargs -n 40 nix-store --delete`
  frees them (only dead paths go).
- `check-release.sh` refuses `/work/mono` because of the untracked
  `AGENTS.md` at its root ("the tree is not clean"): `--allow-dirty`
  there, or a clean clone. The file was untracked at the mission's
  start and is left so.
- `check-icanhaz-sdk.sh` read the editor's `dist` without building it:
  on a tree whose `dist` was stale it failed at eznote's typecheck.
  It builds what it needs now; the other gates that read a `dist`
  (`check-tray.sh`? eznote's `test:all`) were not looked at for the
  same.
- A capture run against a dev server broke when a gate ran
  `pnpm install` under it (Vite re-optimised, the page reloaded
  mid-scene, the script waited for ever on an editor that was gone).
  `A.mjs` has no overall deadline a scene.
- Two builders drove real windows on one Xvfb display (`:14`) at the
  same time; one run clicked and typed while the other's windows were
  up. The capture scripts take a display now; nothing allots them.
- `/work/wt/lib/keep-both.py` resolves a both-appended SESSION.md by
  keeping both sides: a builder that *moves* its own lines makes
  duplicates under two headings (three of E's were removed by hand).
- `tabs-2-title-bar-with-the-tabs` read every `.ezco-mde-context-menu-note`
  in the app's menu and broke when item D added a line there: a
  scenario that asks for "the menu's note" is fragile to any second
  one.
- `rig agent usage` (the operator's m130) is not a command in the
  guest: the lead cannot read the window and acts on the readings the
  operator sends.
- Five Fable agents and the lead reached the account's Fable limit 55
  minutes after the start (HTTP 429, "You've reached your Fable
  limit"): every agent stopped mid-step and the lead with them, for
  ten hours. Nothing was lost because worktrees keep uncommitted
  files and each agent resumes by its id with its context.
- `C-eznote.sh` ends the app with `xdotool windowclose`, which destroys
  the window under it: GDK then aborts eznote with `BadDrawable` ("Aborted
  (core dumped)" in the script's output, twice a run). Noise, not a
  crash of the app's own; `windowquit` (the window manager's close)
  would end it as a person does. Under a load of 30 the same script
  once gave up waiting for the second start's window (60 s).
- The final pass (2026-11-25): building the editor's dependencies
  (`pnpm --filter "@joinezco/markdown-editor^..." run build`) runs
  cargo itself (iroh-web's wasm crate, about 250 crates): it is not a
  TypeScript-only step and can overlap another cargo build.
- `B-census.mjs`'s count is not steady to the last line: the block's
  mark in the gutter is counted 16 to 18 times from run to run (where
  the caret happens to stand in a scene). Its JSON names no scene.
- A subagent's harness refused to write a file named `findings.md`
  under `/work/wt` ("report files"); it kept `steps.log` instead. A
  brief should name a log, not a report.

## The port to wRPC 0.19 (found on the way)

- `src/apps/icanhaz/scripts/build-wasm.sh` fails in a worktree placed inside
  another checkout (`tmp/<worktree>`): the guests are excluded from their own
  workspace, so cargo walks on up to the outer one, which does not exclude
  them. An empty `[workspace]` in each guest would settle it, but annotate
  inherits the root's lints.
- The `shipped` tests of icanhaz-host fail under umask 002: the daemon
  rightly distrusts group-writable directories, and the tests make theirs
  with the caller's umask.
- A provider's handler is not dropped when the daemon gives up on its call:
  it hears `Forwarded::reset` and must act on it. One that does not runs to
  its own end.
- `web/src/generated/{broker,components}.ts` were generated before the WIT
  gained the `provided` and `configuration` kinds and component visibility:
  the generator now writes more than they hold. Nothing in the browser uses
  those yet.
- A child that ignores the end of its stdin and prints nothing (`sleep`)
  outlives a caller that vanished, until its grant ends: nothing but its next
  output tells the host that nobody reads (`host/src/process.rs`,
  `terminal.rs`). It did before the port too.
- A `future` parameter cut short leaves the guest waiting until its store
  ends (`ending_with`, `host/src/component_serve.rs`). No shipped interface
  takes one.
- Names are matched by semver-compatible version now, so an application that
  declares `foo:bar/x@1.0.0` also keeps a store component's
  `foo:bar/x@1.2.0` from being served (and the other way round).
- Browser tests of `icanhaz/web` that fail on `4ee930640`, before the port,
  as they do after it (besides `components.browser.test.ts`, noted above):
  `links.browser.test.ts` "is fetched from another daemon's registry" (the
  publisher's registry answers "no manifest example/links:v1" though the
  harness's `publish` succeeded) and "is the editor's link index and
  resolver" (the panel never lists the backlink);
  `inference-editor.browser.test.ts` "rewrites a selection" (the Apply
  button is never enabled). `watch.browser.test.ts` passes but leaves an
  unhandled rejection: it closes the connection under its own `writeFile`.
- cel-cpp is built inside cargo's registry directory (`cel-build-utils`),
  so two checkouts that build it at once break each other's build
  ("failed to copy … No such file or directory"). Build one at a time.
- Tests that read captured logs through `tracing::subscriber::set_default`
  can miss a line when another test's thread reaches the log statement first
  (why: `capture_log`, `witmproxy/src/test_utils/mod.rs`). witmproxy's use
  that helper; icanhaz's five (`annotate_tests.rs`, `owned_state.rs`,
  `iroh_tests.rs`, `broker.rs`) still can.
- Two checkouts must not share a `target`: test binaries of one hold the
  other's paths (`CARGO_MANIFEST_DIR`) and are not rebuilt.
- `ezcap/tests/witmproxy_env.rs`,
  `request_context_flattens_like_the_hand_written_mirror`, fails ("no decl
  `call.args.content`"). The test and the WIT it reads are unchanged by the
  wRPC port, so it likely failed before; not run there. `check-icanhaz.sh`
  names the test targets it runs, and this is not one of them.
- `a_short_lease_fails_closed_and_a_returning_daemon_reconciles` (witmproxy)
  failed once in a full `--features remote` run beside two other suites, then
  passed in the next full run and in six runs at once. Cause not known: that
  run's log was not kept.
