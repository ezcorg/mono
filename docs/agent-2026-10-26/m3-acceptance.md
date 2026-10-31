# Mission 3: acceptance passes

Each stream's build tried as the maintainer tries it, by a subagent that
had not seen its code: the maintainer's items verbatim, real keys,
clicks and pastes, both browsers, both sides where there is a peer.

## links (2026-10-30)

Build: `wip/links` at a25113b, own dev server on 5189 (no COEP header).
Driven through Playwright (`/work/bin/pw-chromium`, `/work/bin/pw-firefox`,
headless, 1400×900): a small driver of my own for the exploration
(`tmp/accept/repl.mjs`, one page per browser, the demo's own vault; Firefox
in a persistent profile on /dev/shm) and three scenarios of my own in the
suite's form for the two-sided checks (`scenarios/accept-links.mjs`, run
through `pnpm scenarios` under a temporary `*.scenario.mjs` copy: 6/6 pass,
three scenarios × two browsers, host and peer on `?ws`). Pastes: the page
wrote the clipboard (`navigator.clipboard.writeText`), then Ctrl+V; it
arrived as a paste in both browsers. Navigation: the title bar's search
(type, Enter). Full-size pictures in `src/typescript/markdown-editor/tmp/shots/`
(`accept-links-<item>-<step>-<browser>.png`, the single page being the host) and
`tmp/scenarios/<browser>/accept-links-*/`; the ones named below are 50 % copies in `docs/agent-2026-10-26/shots/`, their `m3-accept-links-` prefix dropped in the tables.

Not tried, and why: a loaded YouTube player's content (the sandbox's proxy
refuses youtube-nocookie.com: the frame shows "error sending request for
url", in both browsers; the caret was tried around that frame all the
same); Zen itself and a dev server that sends COEP (the maintainer's
Firefox trouble), as the brief's dev server sends none.

### 3. Link previews when the target is edited

| What I did | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| test.md, *Link previews*: click `https://ogp.me/`; in the popover's field End, Backspace (`https://ogp.me`), Enter | Card stays; line becomes `https://ogp.me`; no refetch seen | Same | `m3-accept-links-03-c-committed-{chromium,firefox}-host` | passes |
| × on the card, then click the link | Written `[https://ogp.me]{.nopreview}`; popover shows the card with a pin (*Show in note*) | Same | `03-f-popover-after-hide-*` | passes |
| Card hidden: in the field type `/`, then `#about` (still editing) | Popover keeps the card, the pin offered at each step; pin pressed while editing: target committed and card shown | Same | `03-h-editing-fragment-*` | passes |
| Hidden again, field edited back to `https://ogp.me`, Enter | Stays hidden (`{.nopreview}` kept on the new target); popover offers the pin; pin brings it back | Same | (log) | passes |
| `http://ogp.me/` (scheme), Enter | Same card, no request seen | Same | (log) | passes |
| Real change: Ctrl+A, type `https://example.com/`, Enter | Popover previews *Example Domain* while typing; card refetched to *Example Domain* | Same | `03-m-real-change-committed-chromium-host` | passes |
| Ctrl+Z after a change | Back to `https://ogp.me/` with its card | Same | (log) | passes |
| Inline link `[the Open Graph protocol](https://ogp.me/)`: popover, End, Backspace | Popover card follows (`https://ogp.me`), Markdown target updated; no pin (an inline link has no card in the note) | Same | (log) | passes |
| Two sides: host types `https://ogp.me/` at the end of sharing.md, shares *edit*; peer joins by pasting the link into the title bar; host edits the target, hides, edits with the card hidden, pins | Peer keeps the card through the edit, loses it on hide, gets it back on the pin | Same | `3-scn-committed-*-{host,peer}`, `3-scn-pinned-*-peer` | passes |
| Neighbour: edit the URL's text in the note (click at its end, Backspace the `/`) | The link becomes `[https://ogp.me](https://ogp.me/)`: text and target now differ, card keeps the old target | Same | `03-u-text-slash-deleted-chromium-host` | looks wrong (below, 2) |
| Neighbour: rest the pointer on the inline link (the note says it shows its card) | No card after 3 s | Same | `03-z-inline-hover-fresh-chromium-host` | looks wrong (below, 1) |

### 4. Removing an auto-inserted embed

| What I did | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| New note `accept-embeds.md` (title bar, *Create new file*), type a line, Enter, paste `https://soundcloud.com/mogotvibez/gangsta-1`, Enter, type a line | SoundCloud card under the link | Same | `04-f-after-enter-chromium-host` | passes |
| Press the card (player loads), then *Remove* on its bar | Player gone, link stays, `[url]{.nopreview}`; reload and reopen: no player | Same (the SoundCloud player loads in Firefox too) | `04-h-player-hover-chromium-host`, `04-i-removed-loaded-player-*` | passes |
| Click the link | Popover offers *Show player*; pressed: card back, `{.nopreview}` gone | Same | `04-l-popover-show-player-*` | passes |
| Unloaded card: hover, × at its corner | Removed as above; Ctrl+Z brings it back | Same | `04-n-card-hover-x-chromium-host` | passes |
| Keyboard: ↑ onto the card, Tab (to the ×), Enter | Removed, link kept | Same | `04-t-x-by-keyboard-*` | passes |
| Two in a row (YouTube, SoundCloud) and one in a list item (Vimeo): × on the first and on the list's | Each written `{.nopreview}` in place (the list item keeps its bullet); the other stays; popover on the list's link offers *Show player* | Same | `04-q-two-removed-row-and-list-*` | passes |
| Two sides: host pastes the URL into sharing.md, shares; peer joins; host ×; peer clicks the link, *Show player* | Peer loses the player with the host; peer's popover offers it back; host sees it back | Same | `4-scn-removed-*-peer`, `4-scn-popover-*-peer`, `4-scn-back-*-host` | passes |

### 6. The caret and an embed

| What I did | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Typed note: text, YouTube URL, SoundCloud URL, text, a list with a Vimeo URL as its 2nd item, text. ↓ from the first line nine times, then ↑ nine times | Each card is a stop: URL line, then its card (ring and × shown), then the next line; same upwards | Same | `06-b-down-2-*`, `06-c-up-5-*` | passes |
| YouTube card selected, Backspace; Ctrl+Z | Card and its line gone; undo restores | Same | `06-e-youtube-backspaced-*` | passes |
| → at the end of a URL; ← at the start of the line under a card; ← at the start of a URL line under another card | Lands on the card each time | Same | (log) | passes |
| SoundCloud card selected, Delete | Removed with its line | Same | (log) | passes |
| List: ↑ from *third item*, Backspace; ← from its start, Delete | The Vimeo item goes, the list stays well formed (`* first item\n* third item`) | Same | `06-q-list-card-selected-*`, `06-r-list-card-backspaced-*` | passes |
| YouTube player loaded (frame present), ↓ onto it, ↑ back, Backspace | Selected and removed like a card | Same | `06-v2-loaded-player-selected-*` | passes |
| embeds.md's explicit form `![Big Buck Bunny…](youtube)`: ↓ onto it, Backspace, Ctrl+Z | Node-selected, removed, restored | Same | `06-z-explicit-player-selected-*` | passes |
| Neighbour: End then → with no gap between the keys | Skips the card (lands on the next line); with 30 ms between them it lands on the card | Lands on the card at 0 ms too | (log) | known race (builder's note, *Open*); a person will not hit it |
| Neighbour: card selected, type `x` | Nothing happens (the key is swallowed) | Same | `06-y-typed-on-card-chromium-host` | acceptable; noted (below, 4) |

### What failed or looked wrong, ranked

None of the three items fails. What looked wrong, most important first:

1. **An inline link shows no card when the pointer rests on it**, though
   test.md says it does ("shows its card when the pointer rests on it").
   Steps: open the demo (test.md), click *Link previews* in the outline,
   move the pointer onto *the Open Graph protocol* and keep it there 3 s:
   no card, in both browsers (`03-z-inline-hover-fresh-chromium-host`).
   The click opens the popover with the card, so the preview itself
   works. Could be headless Playwright's hover (`(hover: hover)` does
   match), or a setting; not part of the items, worth one look.
2. **Editing a bare URL's text in the note splits text from target.**
   Steps: test.md, click at the end of `https://ogp.me/`, Backspace: the
   line reads `https://ogp.me` but is now `[https://ogp.me](https://ogp.me/)`
   in the Markdown, and the card follows the old target
   (`03-u-text-slash-deleted-chromium-host`). A person editing the URL
   where it stands would expect the target to follow the text, as the
   popover's field does. The item's sequence (through the popover) is
   fine.
3. **The link popover sits over the outline or the title bar.** It is
   centred above the link, so for a link at the start of a line it covers
   the rail's outline (`03-c-committed-*`, `03-f-popover-after-hide-*`)
   and for a link on the note's first lines the title bar's file name
   (`04-l-popover-show-player-*`). Arrowing through a URL line also opens
   it over the line above (`06-b-down-2-*`). Cosmetic.
4. **Typing on a selected card does nothing.** The card behaves as
   selected for arrows, Backspace and Delete, but a typed letter is
   swallowed, where a selected image or code block would be replaced
   (`06-y-typed-on-card-chromium-host`). Arguably right for a player; say
   so if intended.
5. **Firefox: the block gutter's ¶ for the line under a loaded player
   stays where the line was before the player grew.** Steps: in Firefox,
   accept-embeds.md with a SoundCloud card and a line under it, press the
   card: the ¶ for the line under it stays 120 px too high, inside the
   player (`04-g2-player-loaded-later-firefox-host`); Chromium places it
   right.
6. Minor, outside this stream: *Create new file "accept-embeds"* in the
   title bar makes `accept-embeds.txt`, a plain-text file, not a note.

### Verdicts

- 3 (target edited): clean, both browsers, both sides.
- 4 (removing an auto-embed): clean, both browsers, both sides.
- 6 (caret and embed): clean, both browsers; only the known
  zero-gap key race (Chromium) remains.
## chrome (2026-10-30)

Acceptance of `wip/chrome` at 6d2ff75, as the maintainer: my own dev
server (port 5191), Playwright with real keys, clicks and pastes,
Chromium and Firefox. Two sides: `?ws&peer` (host shares through the
dialog, the Peer pane pastes the link into its title bar's field) and
two browser contexts through the suite (`sharedPair`). Firefox ran on
disk profiles (`/work/ff-profile-acc-chrome-*`, the maintainer's case)
and through the suite on tmpfs and with `--ff-disk`. My scenarios:
`scenarios/accept-chrome.scenario.mjs` (not committed; four scenarios:
commands, indicators on two browsers, autosave rounds in a new note,
autosave rounds in the device settings file). Full-size shots and the
probe scripts: `src/typescript/markdown-editor/tmp/shots/accept-chrome-*`,
`tmp/acc/*.mjs`. I read neither the stream's source nor its diff; the
note only after my attempts.

### Item 7: the context menu label class

| What I did | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Opened, light and dark: the block menu (gutter ¶), the selection menu (double-click a word, the ⋯ pill), `/callout` and its kinds, the callout's icon (kind change), the comments panel's chevron, a comment's chevron, the save dot's menu, the share dialog, the presence detail (both panes). Counted `[class*=context-menu-item-label]` in the DOM and in every stylesheet rule, before and after. | 0 elements, 0 rules; labels sit in the items; every menu aligned and legible in both themes | same | `m3-accept-chrome-7-*` (block-menu, selection-menu, callout-kinds, comments-panel-menu, comment-menu, save-menu, share-dialog, presence-detail; light and dark) | passes |

### Item 8: the Commands results

| What I did | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Ctrl+Shift+P (Chromium), Ctrl+Alt+P (Firefox), and `>` typed in the title bar's field; empty, then `head`, `list`, `share`, `save`, `settings`, `open`, `live`, `bullet`, `quote`, `table`, `callout`; plain demo and `?ws`. `/` on an empty line in the note, `head`, Enter, typed. | Commands only: Save, Stop saving as you type, Fold, Toggle panels, (on `?ws`) Share this note…, Open share link…, Edit live, Show who wrote what, Open a peer pane, Open/Create/Import, Settings. No block insertion for any query. `/` lists the 16 blocks; `/head` Enter makes `# …`. | same | `m3-accept-chrome-8-commands-all-chromium`, `-8-commands-head-chromium`, `-8-commands-gt-list-firefox`, `-8-commands-share-firefox`, `-8-slash-firefox` | passes (ranking nit below) |

### Item 9: Save as you type, and the dirty indicator

| What I did | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Ordinary note (`sharing.md`; and a new note in the suite): off by the palette, type, watch the dot 3 s, ⌘S, reload, type again | Dot hidden at rest; off + typed: orange dot, "Unsaved changes · autosave off", stays; ⌘S: hidden, saved; reload: text kept, still off | same (disk and tmpfs) | `m3-accept-chrome-9-note-off-dirty-chromium` | passes |
| Eight rounds: on (the dot's menu when it shows, else the palette), a line, off within a second; then ⌘S, reload | 8/8 lines, setting off after, kept after reload | tmpfs: 8/8. Disk: the switch shows 1–5.6 s late; toggles made in that window start from the stale state and flip the wrong way (round 2 "off" left it on) | `m3-accept-chrome-9-note-rounds-chromium` | Chromium passes; Firefox on disk fails (F2) |
| Device settings file (`settings/` mode → Open the settings file) and `global.yaml`: the same steps, and the rounds | All pass: the buffer gets `autosave: false/true`, every line kept, setting holds after reload | tmpfs: passes. **Disk: a typed line is split by the toggle's write (`# round 1 d6xp` → `# round` / ` 1 d6xp`), the YAML no longer parses, every later toggle throws `Document with errors cannot be stringified` and the setting stays on.** Reproduced 4 times (two fresh profiles, my probe and the suite with `--ff-disk`) | `m3-accept-chrome-9-device-rounds-chromium`, `-9-device-garbled-ffdisk`, `-9-scenario-device-garbled-ffdisk` | **fails (F1)**: the maintainer's report, still there in Firefox on disk |
| Another file with unsaved edits (autosave off), and back | Edits kept; leaving saves them (dot "Saved" on return) | same | — | passes (leaving writes; the lead's decision per the note) |
| The indicator's place | Out of the field, its own slot right of it, hidden until there is something to say | same | `m3-accept-chrome-9-note-off-dirty-chromium` | passes |

### Item 10: the presence indicator

| What I did | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| `?ws&peer`: host shares (palette, Can edit, Enter), the Peer pane pastes the link (real Ctrl+V) and Enter; both type; 1400 and 1000 wide, light and dark; the indicators' boxes against the field's box; the presence detail from each pane; Tab from each field; the plain demo and `?ws` before a share. Also the suite's two contexts (host `?ws`, peer `?join&ws`). | Before a share: nothing shows. Shared: presence and save dot right of the field, never inside or overlapping it, both panes, both widths. Detail opens from each side. Tab from the field: presence, then the dot, then the theme toggle. | same | `m3-accept-chrome-10-joined-*`, `-10-tab-from-field-dark-chromium`, `-10-ws-before-share-*`, `-10-plain-no-share-chromium`, `-10-shared-two-rings-light-chromium` | passes (F5, F6 are polish) |

### What failed or looked wrong, ranked

1. **F1. Firefox (disk): toggling "Save as you type" while editing the
   settings file garbles a typed line, and then the toggle is dead.**
   Fresh Firefox profile on disk. Title bar field: `setting` (it becomes
   `settings/`), `settings file`, ↓ to *Open the settings file*, Enter.
   If on, `>` *Stop saving as you type*. Type `# start` on a new last
   line (dot: unsaved). Round: click the dot, click *Save as you type*;
   at once click the file's end, Ctrl+End, Enter, type `# round 1 d6xp`;
   then in the field `>` *Stop saving as you type*, Enter. Within 2 s the
   line reads `# round` / ` 1 d6xp`. Next round, the toggle throws
   `Document with errors cannot be stringified` (page error), the title
   bar shows `!`, the setting stays on whatever is clicked, in this file
   and in every note, until the YAML is fixed by hand. Chromium: 6/6 and
   12/12 (varied delays) intact. Shots
   `m3-accept-chrome-9-device-garbled-ffdisk`,
   `-9-scenario-device-garbled-ffdisk`. Repro: `tmp/acc/ffrace.mjs`;
   suite: `pnpm scenarios --browser firefox --ff-disk --grep settings-file`
   (`accept-chrome-settings-file-rounds`). Not seen on tmpfs.
2. **F2. Firefox (disk): the switch shows seconds late and a second
   toggle flips from the stale state.** In a note, `>` *Stop saving as
   you type* / *Save as you type* alternately: shown after 7, 55, 1137,
   5639, 5647, 159 ms (`tmp/acc/fflat.mjs`). Meanwhile the dot's menu and
   the commands show the old state; the eight rounds in `sharing.md`
   ended rounds 2, 4, 5 on after an "off". A person sees "it turned
   itself back on".
3. **F3. After a reload, typing in `test.md` goes into the code block's
   file tab.** Chromium, `test.md`: click the end of "This editor
   supports Markdown syntax.", Enter, type `Alpha.`; wait 1.5 s;
   reload; click the same line's end, Enter, type: the keys land in the
   *Virtual filesystem* code block's tab field (`src/App.tsxBeta line
   here`, its Save as/Rename menu open), the page scrolls there. Stack:
   `codeblock.ts` `setSelection` focuses `cm-toolbar-input` on the
   transaction after the click. On every load that block's field also
   takes the focus at about 0.5–1.5 s and the page may jump to it.
   Firefox: no steal seen. Shot `m3-accept-chrome-9-reload-focus-stolen-chromium`.
   Probe `tmp/acc/steal2.mjs chromium on`. May predate this stream.
4. **F4. "Create new file" names the new file in the title bar before
   the editor shows it; what you type meanwhile goes into the old note.**
   Field: `fresh-x.md`, ↓ to *Create new file "fresh-x.md"*, Enter: the
   field says `fresh-x.md` at once, the old note stays in the editor for
   about 1 s (Chromium) or 5 s (Firefox on disk). The suite's run on disk
   typed its rounds into `sharing.md`. Shot
   `m3-accept-chrome-9-new-file-typed-into-old-ffdisk`.
5. **F5. Shared and waiting: two identical hollow rings.** After *Share
   this note…*, before a peer joins, the presence ("waiting for a peer")
   and the save dot ("Saved · autosave on") are the same ring side by
   side. Also the save dot shows "Saved · autosave on" once shared,
   where the plain demo hides it in that state. Shot
   `m3-accept-chrome-10-shared-two-rings-light-chromium`.
6. **F6. With autosave on, the dot's menu cannot be reached.** The dot is
   hidden while autosave is on, even dirty (Chromium); only the palette
   or the settings turn autosave off, so "toggle off from the dot's
   menu" is not possible. In Firefox the dot does show while a slow save
   runs. Decide whether that is meant.
7. **F7. Smaller things.**
   - Typing `settings` into the field yields `settings/s`: `setting`
     switches to the settings mode and the last `s` becomes the query.
   - Clicking the field at rest puts the caret after the file name
     (`test.md|`); typing appends (`test.mdsettings`).
   - In the settings mode `open the` and `Open the settings file` match
     nothing; `open` and `settings file` find the row.
   - In the settings file (a code view), Ctrl+Shift+P, Ctrl+Alt+P and
     Ctrl+P do nothing; only `>` in the field reaches the commands.
   - `share` ranks *Open a peer pane* above *Share this note…*; `head`
     matches *Fold this block*; `fold` matches *Toggle side panels*.
   - The peer's title bar field stays empty after joining (no note name).
   - Tab from the field leaves its dropdown open.
   - The field moves left as the indicators appear (193 → 162 → 152 px).
   - Firefox on disk: the field's first search shows no row for 12–15 s
     after load; opening a settings file shows an empty editor, with the
     old name in the field, for 3–10 s.
   - Firefox on disk, once: a line typed with autosave on, reloaded
     1.5 s later, was gone (the save not done yet). Not reproduced.

Gates of this pass: suite (`--grep accept`) Chromium 4/4; Firefox tmpfs
4/4; Firefox `--ff-disk` 2/4 (F1, F4). The builder's
`settings-file-autosave` and `settings-file-race` pass in both on tmpfs.

## chrome, second pass (2026-10-30)

Second acceptance of `wip/chrome`, at e28a35c, played as the maintainer.
I used my own dev server (port 5191), Playwright with real keys, clicks
and pastes, and three setups: Chromium; Firefox on a tmpfs profile
(`/dev/shm/ff-profile-acc2-chrome-*`); Firefox on a disk profile
(`/work/ff-profile-acc2-chrome-*`, the maintainer's case: the first open
took 76 s, and the title bar's first search returned rows only after
10-15 s). For two sides I used two contexts on one share: the host on
`?ws` shares through the dialog, and the peer on `?join&ws` pastes the
link into its title bar (a real Ctrl+V). Probes:
`src/typescript/markdown-editor/tmp/acc2/*.mjs`. Full-size shots:
`tmp/shots2/`. New scenarios: `scenarios/accept2-chrome.scenario.mjs`
(not committed). I read neither the stream's source nor its note or
diff.

Suite: `--grep accept-chrome` passes 8/8 on Chromium and Firefox tmpfs.
On a fresh Firefox disk profile, 5 of 6 `accept` scenarios pass; the
failure is `accept2-chrome-new-file-typed-at-once`.
`accept2-chrome-new-file-typed-at-once` also fails on Chromium and
Firefox tmpfs (G2).

The first run on disk used the old suite profile
(`/work/ff-profile-scn-host-5191`). There, `autosave-rounds` and
`settings-file-rounds` failed: the profile's device file was still
broken by F1 from the first pass (`# round 1` / ` bei6`), the dot was
red, and no toggle took. The cause is leftover state, not this build.
A fresh profile passes.

### Item 7: the context menu label class

| Steps | Chromium | Firefox tmpfs | Firefox disk | Shots | Verdict |
|---|---|---|---|---|---|
| Opened each menu in light and dark: the block menu, the selection menu, `/callout` and its kinds, the callout icon's kind change, the save dot's menu, the share dialog, the presence detail (both sides). Counted `[class*=context-menu-item-label]` elements and stylesheet rules. | 0 elements, 0 rules; labels sit directly in the items; aligned and legible | same | same (the probe's profile) | `m3-accept2-chrome-7-*` | passes |

### Item 8: the Commands results

| Steps | Chromium | Firefox tmpfs | Firefox disk | Shots | Verdict |
|---|---|---|---|---|---|
| The commands key (Ctrl+Shift+P / Ctrl+Alt+P), `>` in the field, then `head`, `list`, `share`, `save`, `settings`, `open`, `quote`, `table`; `/` and `/head` in the note | Actions only: Save, Stop saving as you type, Fold, the panel toggles, Open/Create/Import, Settings, and Share and Live on `?ws`. No block insertion for any query. `/head` + Enter inserts `# …` | same | the suite's `commands-are-actions` passes | `m3-accept2-chrome-8-commands-*` | passes |

### Item 9: Save as you type, and the dirty indicator

| Case | Steps | Chromium | Firefox tmpfs | Firefox disk | Shots | Verdict |
|---|---|---|---|---|---|---|
| A. Off from the dot, type, the dot, ⌘S, reload | `sharing.md`, the device file, `global.yaml`: dot → *Save as you type* off; type a line; watch the dot 3 s; Ctrl+S (sampled every 15 ms); reload | Off in 30-34 ms; the dot shows "Unsaved changes · autosave off" (orange) and holds it; Ctrl+S goes dirty → saving → saved (257 ms note, 15 ms yaml); after reload the line is kept and the setting is still off | the same (17-260 ms) | the same; the switch in 48-59 ms, saved in 0.6 s (note) and 1.3 s (device) | `9-note-dot-menu-chromium` | passes (F2's lag is gone) |
| B. Eight rounds: on (dot), a line at once, off (dot) | the same three files | 24/24 lines whole, the YAML parses, the setting ends off, no page error, all kept after reload | the same | the same, 24/24 | `9-note-rounds-ffdisk`, `9-device-rounds-ffdisk`, `-ffshm`, `9-global-rounds-chromium` | passes |
| B'. Harder: on (dot or `>` commands, alternating), a long line typed at once (40 ms per key), off the other way, another long line; 6-10 rounds, 7 runs on disk | the device file | 8/8 and 10/10 runs whole | 8/8, 10/10 | **4 of 8 runs drop a typed space in a line typed right after "on"** (2/16, 5/20, 1/20, 1/6 lines; 0 in the others). `# round 6a …` lands as `#round 6a …`, sometimes indented `  #round …`; `k1wica: typed…` lands as `k1wica:typed…`, the YAML stops parsing, the dot turns red and every later toggle is refused | `9-space-dropped-ffdisk`, `9-key-colon-space-dropped-ffdisk` | **fails (G1)** |
| C. Toggle twice quickly | The dot's switch twice (the menu closes on the click, so dot → switch twice), then `>` on and off back to back; 3 s later | Back where it started; the file parses | same | same | — | passes |
| D. Leave with unsaved edits, come back | Autosave off; type a line; title bar → `test.md`; back | The dot was dirty; leaving saves (shows "Saved" away and on return); the line is kept, also after reload | same | same | `9-device-left-and-back-ffdisk` | passes (leaving writes, as decided) |
| E. "Create new file" and type straight after the press | Field: `fresh-x.md`, ↓ to *Create new file*, Enter, type a sentence at once (35 ms per key) | **The first key is lost** (`yped straight…`); a 60 ms pause before typing loses nothing | **The first key is lost** | **Everything typed in the first ~3-4 s is lost**: the field shows "Creating fresh-x.md…" with the old note and swallows the keys; the new note opens empty. The old note is untouched (F4's typing into the old note is fixed) | `9-new-file-creating-keys-lost-ffdisk`, `9-new-file-first-key-lost-chromium` | **fails (G2)** |
| F. The dot's look | At rest, dirty, saving, error; light and dark; next to presence once shared; at 1400 and 1000 | At rest: a 6 px muted filled dot. Dirty: an 8 px orange dot. Error: red, and the field explains it ("Settings not saved: Expected YAML collection at files…"). Saving shows only on a slow disk. Shared and waiting: presence is a hollow ring, the save dot a filled dot (two distinct forms; F5 fixed). Joined: presence is the avatar plus a blue 8 px status dot, then the save dot | same | same (saving visible ~0.5 s) | `9-10-dot-forms-chromium` (top to bottom: waiting, joined host, joined peer, dark, dark dirty, light dirty) | passes; one nit (G5) |
| G. Neighbours in the settings file | A file with only a comment, then the toggle; comments above, inside, after and inline; an unknown key; `files:` with no map | Comments kept except in a **comment-only file, where the first toggle deletes the comment** and writes the header and `files:` instead. The first toggle adds blank lines once. An unknown key is fine. `files:` holding a scalar: the toggle is refused with the reason in the field and a red dot | — | — | `9-comment-only-file-lost-chromium`, `9-settings-not-saved-chromium` | G3 (minor) |

### Item 10: the presence indicator

| Steps | Chromium | Firefox tmpfs | Firefox disk | Shots | Verdict |
|---|---|---|---|---|---|
| Host `?ws`, peer `?join&ws` (two contexts). The host shares by the palette (Can edit); the peer pastes the link in the title bar, Enter. Both type. Light and dark; 1400 and 1000 wide; the presence detail and the dot's menu from each side; Tab from the field | Before a share: the save dot alone. Shared: a ring, then the dot. Joined: avatar + status dot, then the save dot, right of the field on both sides at both widths; never inside or over the field. Field box 497-817 vs indicators at 1207+ (1400); 297-617 vs 807+ (1000). The detail opens from each side. Tab goes field → presence → dot → theme | same | the suite's `indicators-two-browsers` passes on a disk profile | `10-joined-1400-*`, `10-1000-*`, `10-presence-detail-firefox-host`, `10-dark-1400-firefox-peer` | passes |

### What failed or looked wrong, ranked

1. **G1. Firefox on disk: turning "Save as you type" on and typing at
   once in the settings file can drop a typed space; a dropped `: `
   breaks the file.** Firefox, profile on disk. Open the device
   settings file (title bar: `setting`, `settings file`, ↓ *Open the
   settings file*, Enter). Turn autosave off. Round: dot → switch
   (on). At once, click the file, Ctrl+End, Enter, and type a long line
   at about 25 keys/s. Then `>` *Stop saving as you type*, Enter, and
   another line. Repeat for 8-10 rounds, alternating the dot and the
   commands. In 4 of 8 runs, 1-5 of the "on" lines lost the space
   after `#` (`#round 4a …`, some indented `  #round`). In one run with
   key lines, `k1wica: typed…` became `k1wica:typed…`. The YAML then
   stops parsing, the dot turns red, and every later toggle is refused
   (`autosave` stays on whatever is clicked). That is the maintainer's
   "re-enabled itself", reached by a smaller route than F1. Never seen
   on Chromium or tmpfs, or in the suite's 8 rounds on disk. Probe:
   `tmp/acc2/stress.mjs ffdisk device 10 a 0 comment` (or `… key`).
   Shots `9-space-dropped-ffdisk` (line 32),
   `9-key-colon-space-dropped-ffdisk`.
2. **G2. "Create new file", then typing at once, loses keys.** Title
   bar field: `fresh-x.md`, ↓ to *Create new file "fresh-x.md"*,
   Enter, type a sentence without pausing. Chromium and Firefox tmpfs:
   the first character is lost (the field keeps the focus for about
   50 ms). Firefox on disk: the whole sentence is lost. "Creating
   fresh-x.md…" shows under the field for about 3-4 s and the keys go
   nowhere. The new note opens empty. Scenario
   `accept2-chrome-new-file-typed-at-once` fails in all three setups.
   Shots `9-new-file-creating-keys-lost-ffdisk`,
   `9-new-file-first-key-lost-chromium`.
3. **G3. A settings file holding only a comment loses it on the first
   toggle.** Chromium, the device file: select all, paste
   `# just a note to myself`, ⌘S. Then dot → switch: the file becomes
   the schema header plus `files:` / `  autosave: false`, and the
   comment is gone. With a `files:` map present, comments everywhere
   survive. The first toggle also adds blank lines (once, no growth).
   A fresh device file is `{}`, and the first toggle writes the flow
   form `{ files: { autosave: false } }`, which is not what a person
   would type. Shot `9-comment-only-file-lost-chromium`.
4. **G4 (F3 from the first pass, still there). On load in Chromium,
   the `test.md` page scrolls to the *Virtual filesystem* code block,
   and that block's tab field takes the focus about 3 s in**
   (`codeblock.ts` `setSelection` focuses `cm-toolbar-input`). Shot
   `9-load-scrolls-to-code-block-chromium`.
5. **G5. Joined: two small dots side by side, told apart only by
   colour.** The presence status dot (blue, 8 px) sits right next to
   the save dot (grey 6 px at rest, orange 8 px when dirty). Shot
   `9-10-dot-forms-chromium`, rows 2-6.
6. **G6. Smaller things.**
   - The peer's save dot offers *Save now* / *Save as you type* for a
     joined note held in memory; it is unclear what saving means
     there.
   - Avatars read `-M` for a peer named `-MKR-zZa`.
   - The error text in the field is technical: "Expected YAML
     collection at files. Remaining path: autosave".
   - The peer's title bar field stays empty after joining (as in the
     first pass).
   - Harness note, not the editor: Ctrl+End then Enter sent 0 ms apart
     acts before ProseMirror reads the moved selection. At human
     speed (30 ms or more) it is fine.

Verdicts: item 7 passes; item 8 passes; item 9 fails (G1 on a disk
profile only, G2 everywhere); item 10 passes.

## chrome, third pass (2026-10-30)

Third acceptance of `wip/chrome` at 9b7e15f, played as the maintainer.
Own dev server on port 5191; Playwright with real keys, clicks and
pastes. Setups: Chromium, and Firefox on a tmpfs profile
(`/dev/shm/ff-profile-acc3-chrome-*`, the reference). Firefox on a disk
profile (`/work/ff-profile-acc3-chrome-a`, first open 101 s, first title
bar search 17.6 s) was run once for the stress case and once for the new
file. Per the maintainer's note, disk timing decides no verdict. Two
sides: the host on `?ws` shares through the dialog, the peer on
`?join&ws` pastes the link into its title bar (a real Ctrl+V). Probes:
`src/typescript/markdown-editor/tmp/acc3/*.mjs`; full-size shots:
`tmp/shots3/`. New scenarios: `scenarios/accept3-chrome.scenario.mjs`
(not committed). I read neither the stream's source nor its note or
diff.

Suite: `--grep accept` 16/18 on Chromium and Firefox tmpfs. Every
`accept-` and `accept2-` scenario passes, including
`accept2-chrome-new-file-typed-at-once` and
`accept2-chrome-settings-on-then-type`, which failed in the second pass.
The two failures are the same assertion, one per browser:
`accept3-chrome-broken-then-repair` (H1 below).

### Item 7: the context menu label class (smoke)

| Case | Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|---|
| Every menu | Light and dark: the block menu, the selection menu, `/callout`, its kinds, the callout icon's kind change, the comments chevrons, the save dot's menu. Also the share dialog and the presence detail from each side (the item 10 run). Counted `[class*=context-menu-item-label]` elements and rules at start and end | 0 elements, 0 rules; labels sit in the items; aligned, legible | same | `7-block-menu-dark-firefox`, `7-callout-kinds-chromium`, `7-save-menu-dark-chromium`, `7-share-dialog-chromium`, `7-presence-detail-firefox-peer` | passes |

### Item 8: the Commands results (smoke)

| Case | Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|---|
| Commands and `/` | The commands key, empty; `>` plus `head`, `list`, `share`, `save`, `settings`, `open`; Ctrl+P plus `head`; `/` and `/head` + Enter in the note | Commands lists actions only (Save, Stop saving / Save as you type, Fold, the panel toggles, Open/Create/Import, Settings). `>head` and the rest return no block insertion. `/` lists the blocks; `/head` + Enter inserts `# …` | same | `8-commands-chromium`, `8-commands-head-firefox` | passes |

### Item 9: Save as you type, and the dirty indicator

| Case | Steps | Chromium | Firefox (tmpfs) | Shots | Verdict |
|---|---|---|---|---|---|
| A. Off from the dot, type, the dot, ⌘S, reload | `sharing.md`, the device file, `global.yaml`: dot, switch off; type a line; watch the dot 3 s (every 15 ms); Ctrl+S; reload; reopen | Off in 29-32 ms. "Unsaved changes · autosave off" (orange) holds. Ctrl+S: dirty → saving → saved (note 257 ms), dirty → saved (yaml 16-33 ms). After the reload the line is kept and the setting is still off | the same (48-63 ms to off; note saved in 263 ms) | `9-device-dirty-chromium`, `9-note-dirty-firefox`, `9-global-reloaded-off-firefox` | passes |
| B. 8 rounds: on (dot), a line at once, off (dot) | the three files | 8/8 lines whole, YAML parses, ends off, no page error; the same after ⌘S and a reload | same | — | passes |
| B'. Stress: 10 rounds alternating the dot and `>` commands; a long line typed at once (40 ms per key) after "on", another after "off" | The device file, comment lines and key lines (`kN: …`); `global.yaml` with key lines; then ⌘S and reload | 3 runs, 60/60 lines whole, parses, ends off, setting right after every step, no page error | 4 runs, 80/80 whole, same | `9-stress-after-chromium`, `-firefox`; disk run `9-stress-after-ffdisk` | passes (G1 gone; the one disk run is also 20/20 whole, saved in 205 ms) |
| C, D. Toggle twice quickly; leave dirty and come back | as in the second pass | back where it started; leaving saves; the line is kept after reload | same | — | passes |
| E. A new key line right under the autosave line | Device file `files:` / `  autosave: true`. 6 rounds: toggle (dot, then `>` commands, alternating), and at once: click the `autosave:` line, End, Enter, type `kN…: typed under the autosave line` | Every key line lands whole, indented under `files:`, above the older ones. The autosave line changes value in place. Parses at every round; ends with 7 keys under `files`; block style | same | `9-keyline-after-chromium`, `-firefox` | passes |
| F. A comments-only file, then a toggle | Device file: select all, paste `# just a note to myself` (also: typed, two comments, `{}`, empty), ⌘S, dot's switch, then again | The comment is kept: header, the comment, `files:` / `  autosave: false`, block style. `{}` becomes `files:` / `  autosave: …`, no flow form. The second toggle changes only the value; no growth | same | `9-comment-only-toggled-chromium`, `-firefox` | passes (G3 fixed) |
| G. "Create new file", then type at once | Field: `fresh-x.md`, ↓ to *Create new file*, Enter, type at once (35 ms per key; also 0 ms; also `# title`, Enter, `- item`). Then *Create new file* from the Commands, a name, Enter, type | Every key lands in the new file, none in the old. Saved to disk; kept after reload | same | `9-new-file-typed-chromium`, `-firefox`; disk: `9-new-file-held-ffdisk`, `9-new-file-landed-ffdisk` | passes (G2 fixed). Disk: "Creating…" shows for about 4 s, the keys are held with nothing on screen, then all land in the new file |
| H. Break the settings file and recover | Device file (and `global.yaml`): `# mine: keep me` / `files:` / `  autosave: true`; new line, type `foo: [` (the editor closes it to `foo: []`, which parses; Delete removes the `]`), ⌘S. Watch the dot 4 s. Open its menu. Reload. *Repair the settings file*. Ctrl+Z. Toggle twice | **The dot stays a grey "Saved · autosave on"**: no sign of the error until a reload or a toggle. The menu does gain *Repair the settings file*. After a reload: red dot, and the field explains the YAML error. Repair makes the file parse and toggles work again. **But Repair replaces the whole file** (the comment and every other key are gone, `{}` after a reload) and resets autosave to on. Ctrl+Z does not bring it back | same | `9-broken-saved-grey-dot-chromium`, `9-broken-dot-menu-repair-chromium`, `9-broken-reloaded-red-firefox`, `9-repaired-comment-lost-chromium`, `-firefox` | **fails (H1, H2)** |
| I. The dot's forms | Rest, dirty, saving (caught right after Ctrl+S), error; light and dark; shared (ring) and joined (avatar) beside an error dot | Rest: 6 px grey. Dirty: 8 px orange. Saving: pale blue. Error: red. Shared: a hollow ring, then the dot; joined: avatar, blue status dot, then the save dot. All right of the field | same | `9-10-dot-forms-chromium`, `-firefox` (top to bottom: rest L/D, dirty L/D, saving, broken-but-"saved", error L/D, ring + error L/D, joined + error L/D, after repair) | passes; G5 nit remains |

### Item 10: the presence indicator (smoke)

| Case | Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|---|
| Both panes, both widths | Host `?ws` shares (Can edit); peer `?join&ws` pastes the link in the title bar, Enter; both type; light and dark; 1400 and 1000; the presence detail and the dot's menu from each side; Tab from the field | Indicators outside the field on both sides: field 497-817 vs presence 1207 and dot 1251 (1400); 297-617 vs 807/851 (1000). Detail opens from each side. Tab: field → presence → dot → theme. No page error | same | `10-joined-1400-chromium-host`, `10-joined-1400-firefox-peer`, `10-1000-chromium-peer`, `10-1000-firefox-host` | passes |

### What failed or looked wrong, ranked

1. **H1. A settings file saved broken still shows "Saved".** Chromium
   and Firefox. Open the device settings file (title bar: `setting`,
   `settings file`, ↓ *Open the settings file*, Enter). On a new last
   line type `foo: [`, press Delete to remove the auto-closed `]`, then
   ⌘S. The dot stays a grey "Saved · autosave on" for as long as
   watched; the YAML error is said nowhere. Only the dot's menu gains
   *Repair the settings file*. The error shows only after a reload (red
   dot, explanation under the field) or after a toggle. A toggle in that
   state changes the setting in memory only; the file is not written.
   Scenario `accept3-chrome-broken-then-repair` fails on this in both
   browsers. Shots `9-broken-saved-grey-dot-chromium`,
   `9-broken-dot-menu-repair-chromium`.
2. **H2. "Repair the settings file" throws the file away.** Same file:
   `# mine: keep me` / `files:` / `  autosave: false`, broken as in H1,
   reload, dot → *Repair the settings file*. The file becomes the schema
   header plus `{}`: the comment and every key are gone, in flow style.
   Autosave is back on: the broken file was not read at load, so
   the default was used, and Repair writes it. That is another way to
   reach the maintainer's "re-enabled itself". Without a reload, Repair
   writes the in-memory settings (`files:` / `  autosave: …`); the
   comment is still lost. No confirmation; Ctrl+Z in the file does not
   undo it. Shots `9-repaired-comment-lost-chromium`, `-firefox`.
   Expected: drop or comment out only the unreadable part, or ask
   first.
3. **G4 (still there).** On load, `test.md` scrolls to the *Virtual
   filesystem* code block (Chromium, and Firefox on tmpfs and on disk). Shots
   `9-broken-reloaded-red-firefox`, `9-new-file-held-ffdisk`.
4. **G5 (nit, still there).** Joined: the blue presence status dot and
   the save dot sit side by side, told apart by colour; the save dot's
   "saving" is pale blue, near the presence blue. Shots
   `9-10-dot-forms-*`.
5. **Smaller.**
   - After Repair, and after the reload in the stress run, the
     editor's buffer and the file on disk differ by blank lines
     (editor `…\n\n\nfiles:` vs disk `…\n\nfiles:`) while the dot says
     "Saved".
   - With `global.yaml` open, the dot's switch writes `autosave` to the
     device file; `global.yaml` is unchanged. Probably meant (autosave
     is per device); unsaid in the UI.
   - The peer's title bar field is empty after joining (as before).
   - Disk only, not a verdict: after *Create new file* the typed keys
     are held about 4 s with nothing on screen ("Creating…" under the
     field), then all land in the new file.

Verdicts: item 7 passes; item 8 passes; item 9 fails, only on the
broken-file path (H1, H2). The maintainer's report and the second pass's
G1, G2 and G3 are fixed in both browsers. Item 10 passes.
## live-boundary (2026-10-30)

Acceptance subagent (Opus), branch `wip/live-boundary` at `a77827e`, own
dev server on 5190. The stream's code, note and diff were not read. Two
browser contexts per run through the dev server's `?ws` relay: the host
on `?ws`, the peer on `?join&ws`; the host shares through *Share this
note…* in the palette, the peer pastes the link into the title bar's
field (a real Ctrl+V of its own clipboard in both browsers), real
keystrokes and clicks throughout, navigation through the title bar.
Scenarios in `src/typescript/markdown-editor/scenarios/accept-live-boundary.scenario.mjs`
(named `.scenario.mjs` so the runner picks it up; not committed), run
with `pnpm scenarios --browser chromium|firefox --grep accept-`.
Full-size pictures under the package's `tmp/scenarios/<browser>/accept-*/`;
the ones below are downscaled under `shots/`, named
`m3-accept-live-boundary-<what>.png`.

Totals: Chromium 4/15 scenarios clean, Firefox 6/15. The maintainer's
exact 5b sequence and item 1 pass in both browsers; the failures are
in the neighbouring cases.

### Item 1: joining a share, live by default

| What I did | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Host shares (Can comment, Can edit); peer pastes the link into the title bar, Enter; no further action | The join settles: the dropdown closes, the field reads `sharing.md`, no "Joining…". Opening the dropdown again shows no "Joining…". Status on both sides is `synced with 1 peer · live · verified` | Same | `1-settled-{chromium,firefox}-{host,peer}`, `1-dropdown-firefox-peer` | passes |
| Both carets at once, with no action | Both are drawn on both sides, with names, within 10 s | Same | same as above | passes |
| Peer clicks into item 2; host types in item 3 | The caret is drawn where the other side put it (by document position) | Same | `1-typed-firefox-{host,peer}` | passes |
| Can comment: peer types at the end of item 1 (a suggestion) | **The host keeps drawing the peer's caret where the peer last clicked (end of item 2), not where it is typing.** Still wrong 3 s later. Failed 4 runs out of 4 | Follows: drawn at the end of the suggestion | `1-suggest-caret-chromium-{host,peer}`, `1-suggest-caret-firefox-host` | fails in Chromium (failure 4) |
| Can edit: peer types | Follows | Follows | n/a | passes |

### Item 5b: the grant boundary

| What I did | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| The maintainer's sequence, for Can comment and for Can edit: peer types in item 1; host: title bar, `settings`, *Open the settings file* (`.settings/theo/devices/<id>.yaml`); host types `# hostsecret…` there; host opens `scratch.md`, types a word, `/embed` + YouTube URL after a paragraph, then a second `/embed` (in a list item in Firefox; it landed right after the first embed in Chromium); peer types while the host is away; host comes back to `sharing.md` by the title bar and types | At every step the peer keeps the full note and its own suggestion or text. None of the settings line, the scratch word, the URLs or "youtube" reaches the peer's text or Markdown. The host's caret leaves the peer while the host is away, and the host's avatar leaves the peer's title bar. The host draws no peer caret in the settings file or in scratch. Back on the note, the host gets both of the peer's sentences (as suggestions under comment), the carets come back on both sides at the right positions, and the host's new words reach the peer | Same | `5b-suggested-firefox-host`, `5b-settings-{chromium,firefox}-peer`, `5b-settings-firefox-host`, `5b-embed-{chromium,firefox}-{host,peer}`, `5b-back-{chromium,firefox}-{host,peer}` | passes |
| The instance settings file (*Change settings for* pressed once gives `.settings/theo/instances/demo.yaml`), typed in; then back | Nothing reaches the peer and no caret is drawn there | Same | n/a | passes |
| A same-named note in another folder: host creates `docs/sharing.md` from the title bar and types in it; peer types meanwhile; host goes back | No words cross either way. No carets are drawn. The peer's words are on the host's `sharing.md` once it is back | Same (Can comment; the Can edit run hit a leftover `docs/sharing.md` from the persistent profile) | `same-name-firefox-{host,peer}` | passes |
| A fence named by a host file the peer was not given (```` ```src/demo/sharing.ts ````), typed **before** sharing | The peer gets an empty fence named `src/demo/sharing.ts`, with none of the file's lines | Same | n/a | passes |
| The same fence typed **while live** (Can edit) | **The peer receives the whole file, about 8 KB of `src/demo/sharing.ts`, in the fence.** The peer's fence tab also opens its file dropdown by itself | Same | `fence-live-{chromium,firefox}-peer` | fails (failure 1) |
| The peer navigates: title bar, `peer-own.md`, *Create new file* | **The field reads `peer-own.md`, but the editor still holds the shared note, live.** What the peer then types lands in the host's `sharing.md`: directly under Can edit, as a suggestion under Can comment. The host keeps drawing the peer's caret, and the host's words keep arriving | Same | `peer-create-chromium-peer`, `peer-create-edit-chromium-host`, `peer-create-comment-firefox-host` | fails (failure 2) |
| The peer opens its own settings file (`.settings/guest/devices/<id>.yaml`) and types there; host types meanwhile; peer goes back | Nothing reaches the host, and the host draws no peer caret. **The peer cannot find `sharing.md` in its title bar** (only Save as / Create / Rename are offered), so it had to paste the link again; after that it is live with the host's new words and its earlier suggestion | Same | n/a | fails (failure 5) |
| The host reloads (in a context of my own, without the suite's reseeding init script) | **The share does not resume.** The host shows no live status. The peer shows `waiting for a peer` indefinitely but **keeps drawing the host's caret and avatar** (still there 16 s later). The peer's words after the reload never reach the host. Under Can comment, the host lost the peer's pending suggestion after the reload | Same | `reload-chromium-{host,peer}`, `reload-firefox-peer` | fails (failure 3) |
| A second peer (third context) joins the same link and types | Host: `synced with 2 peers`, two carets. Each peer draws both of the others' carets. The text reaches everyone | Text reaches everyone. **The two peers do not draw each other's carets** (each draws only the host's) within 6 s | `peer2-{chromium,firefox}` | passes in Chromium; fails in Firefox (failure 6) |

### What failed or looked wrong, ranked

1. **The contents of an ungranted file reach the peer through a fence typed while live** (both browsers).
   Steps: the host shares `sharing.md` with Can edit, and the peer joins. On the host, click at the end of item 3, then Enter, Enter, type
   ```` ```src/demo/sharing.ts ````, Enter. The host's fence loads the
   file, and the peer's fence then shows all of its lines (the file
   starts `import { memoryVfs, type Transport…`). The same fence typed
   before sharing reaches the peer empty, so the live path is the gap. The README says a fence named by a
   file "reads and writes no file while live", yet the host's fence did read the file.
   Shots: `fence-live-{chromium,firefox}-peer`.
2. **The peer's *Create new file* keeps it in the shared note, live** (both browsers, both rights).
   Steps: the peer joins, clicks the title bar, types `peer-own.md` and
   clicks *Create new file "peer-own.md"*, then clicks into the note and
   types. The title bar reads `peer-own.md`, but the note is still the
   shared one. The typing appears in the host's `sharing.md`: directly
   under Can edit, as a suggestion under Can comment. The host still
   draws the peer's caret, and the host's later words arrive in the peer's
   "peer-own.md". The peer believes it is writing its own note.
   Shots: `peer-create-chromium-peer`, `peer-create-edit-chromium-host`, `peer-create-comment-firefox-host`.
3. **A host reload ends the share silently and leaves a ghost caret** (both browsers).
   Steps: share, join, the peer types, then the host reloads. The host shows no
   status and is no longer sharing. The peer shows `waiting for a peer`
   but keeps drawing the host's caret and avatar indefinitely. The peer's next
   words never reach the host. Under Can comment the host's reloaded
   note has lost the peer's pending suggestion (under Can edit the text
   survived). Shots: `reload-chromium-{host,peer}`, `reload-firefox-peer`.
4. **Chromium, Can comment: the peer's caret on the host does not follow the peer's typing.**
   Steps: share with Can comment and join. The peer clicks at the end of item 2, and the host draws
   the caret there correctly. The peer then clicks at the end of item 1 and types a
   sentence. The suggestion shows on the host, but the peer's caret stays at
   the end of item 2 (document position 391, while it should be about 225).
   This happened 4 runs out of 4. Firefox is right. Under Can edit both are right.
   Shots: `1-suggest-caret-chromium-{host,peer}` against `1-suggest-caret-firefox-host`.
5. **A peer that leaves the shared note cannot find it again by name** (both browsers).
   After the peer opens its own settings file, typing `sharing` in its
   title bar offers only Save as / Create new file / Rename. The only way
   back is to paste the link again. Browsing with `/` showed nothing
   before the peer had created a file.
6. **Firefox, two peers: the peers do not draw each other's carets** (each draws only the host's)
   within 6 s. In Chromium they do. Shot: `peer2-firefox`.
7. Smaller things:
   - While the other side is away, the status still reads `synced with 1 peer · live`, while the README says the status
     "shows it elsewhere in the share". The only cue is the avatar leaving the title bar.
   - A Can comment peer's title-bar dropdown offers `Delete "sharing.md"`.
   - Typing `settings` quickly in the title bar enters the settings mode with a stray filter (`settings/s/`).
   - The first press on *Change settings for* goes to the instance scope (`.settings/theo/instances/demo.yaml`), not "everywhere".
   - Caret name labels sit over the text of the line above (`1-settled-chromium-peer`).
   - Harness: the suite's host context reseeds the demo on every load, including a reload, so `page.reload()` on `t.host()` resets `sharing.md`. I worked around it with a context of my own.

Verdicts: **Item 1**: clean in Firefox. In Chromium it is clean except that
under Can comment the peer's caret on the host does not follow its typing (4).
**Item 5b**: the maintainer's exact sequence is clean in both browsers and
both rights. The boundary still fails on a fence typed while live (1) and on
the peer's *Create new file* (2), and a host reload leaves a ghost caret and
a dead share (3).

## live-boundary, second pass (2026-10-30)

Second acceptance subagent (Opus), `wip/live-boundary` at `6dfe33a`, own
dev server on 5190. I did not read the stream's code, note or diff. Two
contexts over the dev server's relay: the host on `?ws`, the peer on
`?join&ws` (a third context for a second peer). The host shares through
*Share this note…*. The peer pastes the link into the title bar with a
real Ctrl+V of its own clipboard, in both browsers. Navigation is through
the title bar: the settings mode, then *Open the settings file*. Input is
real keys, clicks and pastes throughout. Firefox ran on the tmpfs default
profile, and I did not hit the slow first search.

Scenarios: `src/typescript/markdown-editor/scenarios/accept2-live-boundary.scenario.mjs`
(not committed; run with `pnpm scenarios --browser chromium|firefox --grep acc2-`).
Beyond what is on screen, they listen to the peer's live ports, reading
only, and check that no envelope carries a byte of an ungranted file.
Caret checks are visual: the distance in pixels from the drawn caret bar
to the end of the words just typed. The first pass checked document
positions, which can agree while the bar is drawn somewhere else.

They also use their own `typeAt`. The suite's `typeAt` clicks the last
text node of the paragraph. When another person's caret sits at the end
of the paragraph, that node is the caret's name label, so the click
lands on the line above. My first run's "words typed in the wrong place"
came from this; it is a harness artefact and not reported below.

Final runs: Chromium 5/17 scenarios clean, Firefox 7/17. Every failure
below was seen in at least two runs. Full-size pictures are under the
package's `tmp/scenarios/<browser>/acc2-*/`. The shots named below are
`shots/m3-accept2-live-boundary-<name>.png`, downscaled 50%.

### (a) 5b: the maintainer's exact sequence, both rights

| Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Share and join; the peer types in item 1 (a suggestion under comment). Host: title bar, `settings`, *Settings*, *Open the settings file* (`.settings/theo/devices/<id>.yaml`), types `# hostsecret…`. Host: `test.md`, types a word, `/embed` + YouTube URL, a second `/embed` right after, a third in a list item. The peer types while the host is away. The host comes back by the title bar and types | At every step the peer's note is exactly as it was, character for character. Nothing from the settings file, test.md, the URLs or `youtube` reaches its screen, its Markdown or **any envelope it receives** (the only envelope while the host was away was `away:demo-sharing`). No caret either way while the host is away. Back: both of the peer's sentences are on the host, the carets return both ways, and the host's new words reach the peer with its caret right after them. **But about 10 s after the host left, the peer shows the host's avatar again, and its status drops "1 peer elsewhere in the share"** (see h). Under Can comment, the host draws the peer's caret at the start of the suggestion bar's line, not after its words (see b) | Same content result. The avatar and status come back the same way (in a run where the 10 s passed before the check). Under Can comment the caret is right | `a-settings-*-peer`, `a-embed-*-host`, `a-embedded-*-peer`, `a-back-*-{host,peer}` | **boundary passes** (no content, no caret, no envelope). Presence fails after about 10 s (failure 2) |

### (b) Item 1: the join, live by default, carets at once

| Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Share (comment, edit); the peer pastes, Enter, no further action | Settles: the field reads `sharing.md`, the reopened dropdown has no "Joining…", both sides are `live`, and both carets are drawn on both sides 0.7–1.3 s after the note opens | Same (0.7 s) | `b-settled-*-{host,peer}` | passes |
| The peer clicks at the end of item 2 | Caret drawn there | Same | n/a | passes |
| Can comment: the peer types a suggestion at the end of item 1; the host is sampled every 6 characters | **The host draws the peer's caret at the left edge of the line below, where the suggestion bar sits, not after the suggested words.** It follows for the first few characters, then jumps (2 of 6 samples missed, in every run). After coming back in (a), and after the second reload in (e), the bar is placed the same way or at another position | Follows the words at every sample | `b-suggest-caret-chromium-host` against `b-suggest-caret-firefox-host` | **fails in Chromium** (failure 3) |
| Can edit: the same | Follows | Follows | n/a | passes |
| Can comment: the peer presses Enter in its suggestion and types a word | The peer sees a new list item 2. **The host sees the word glued in bold to the start of the old item 2** ("newline… Open the link in the peer"), with no new item. Accepting it would not give what the peer wrote | Same | `b-split-*-{host,peer}` | fails, both browsers (failure 4) |
| The host types at the end of item 3 | The peer gets the words and the caret right after them | Same | n/a | passes |

### (c) A fence the host types while live (```` ```src/demo/sharing.ts ````)

| Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Share and join (comment, edit). The host types the fence after item 3, then types inside it, then types in item 3, then pastes a second copy of the fence. Under Can edit, the peer clicks into its fence and types | **The peer gets nothing of the file**: an empty fence tagged `text`. No line of the file reaches its screen, its Markdown or any envelope. The host's later words in item 3 reach the peer | Same | `c-fence-*-{host,peer}` | **boundary passes** |
| The host's own note afterwards | The host's fence showed the file at first. Its Markdown is `` ```\n``` `` from the start, with no name. After test.md and back, the host's fence is an empty `text` fence: **the host lost the file reference it typed.** Without a share, the same keys keep `` ```src/demo/sharing.ts `` with the file's text | Same | `c-host-back-*-host` | fails (failure 5) |

### (d) The peer's *Create new file* from the title bar

| Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Can comment: the peer types `peer-own-<x>.md` in the title bar, presses Enter anyway, clicks into the note and types; then empties the field | Offered only *Open file*, *Import…* and *Settings*: no Create, Save as, Rename or Delete, even with an empty field. Enter opens the `/` browse list. What it types next goes to the shared note as a suggestion, with the field reading `sharing.md` | Same | `d-comment-rows-*-peer` | passes |
| Can edit: the same name, *Create new file*, click in the note and type; the host types meanwhile; the peer goes back by typing `sharing` | The new empty file opens and the field names it. The peer's words stay there, the host draws no caret of it, and the host's words do not reach it. The host's status says "1 peer elsewhere in the share". `sharing` offers `sharing.md`; clicking it brings the peer back live, with the host's words and carets both ways | Same | `d-created-*-{host,peer}` | passes |

### (e) The host reloads

| Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| Host in a context without the suite's reseeding. Share and join; the peer types in item 1; the host reloads about 0.5 s after the peer's last key; both type; the host waits 8 s and reloads again; the host closes its tab | Can comment: the share comes back by itself, live, with the pending suggestion still a suggestion after both reloads. The peer's later words reach the host, and closing the tab leaves no ghost caret ("waiting for a peer"). **Can edit: the tail of the peer's sentence is gone after the first reload, on the host and on the peer's own screen** ("peer wrote this vng79." becomes "peer wrote"). 3 runs out of 3. Later words do reach the host, and the second reload (after 8 s) lost nothing new | Same | `e-before-*-peer`, `e-reloaded-*-{host,peer}`, `e-comment-reloaded-*-host` | **fails under Can edit** (failure 1) |
| Timing (Can edit): reloads 1.5, 4 and 8 s after the peer's last words, in items 1 and 2 | Nothing lost | Nothing lost (one Firefox run lost a whole sentence typed right after a reload, on both sides; it did not happen again) | n/a | passes |
| The peer keeps typing (60 ms a key) while the host reloads | **The keys typed around the reload are gone on both sides, the peer's own screen included**: " typing through r13er the reload…" becomes "typingr13er the reload…" or "r13er the reload…". Every run | Same | `e-typed-through-*-peer` | fails (failure 1) |

### (f) A second peer

| Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| A third context joins the same link; peer 2 types in item 1, peer 1 in item 3; peer 2 closes its tab | Text reaches all three, in the right place. The host draws both peers at once. Peer 2 draws the host and peer 1 at once. **Peer 1 draws peer 2's caret only 8.5–10 s after peer 2 joins**, in both rights. **Can comment: peer 1 draws peer 2's caret at the start of peer 1's own suggestion in item 3, not after peer 2's words in item 1.** After peer 2 closes its tab, its caret goes from both sides | Same: the 8.5–10 s delay, and the misplaced commenter caret | `f-*-peer1`, `f-*-peer2` | fails (failures 6, 3) |

### (g) The peer leaves to its own settings file and finds the note by name

| Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| The peer types a suggestion, opens `.settings/guest/devices/<id>.yaml` by the settings mode and types; the host types meanwhile; the peer types `sharing` in its title bar | Nothing of the peer's settings reaches the host, and the host draws no caret. The host's status says "1 peer elsewhere in the share". **`sharing` offers `sharing.md`** (and `/` lists it). Clicking it brings the peer back live, with the host's words, its own earlier suggestion on both sides, and carets both ways | Same | `g-away-*-host`, `g-search-*-peer` | passes (first-pass failure 5 fixed) |

### (h) The status words while the other side is away

| Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|
| The peer in its settings file for 20 s, the host sampled every 2 s | The host shows "1 peer elsewhere in the share", no avatar and no caret for all 20 s. "away from the live note" on the peer | Same | `g-away-*-host` | passes |
| The host in `test.md` for 20 s doing nothing, the peer sampled every 2 s | "1 peer elsewhere in the share" and no avatar for 8 s. **From about 10 s, the peer shows the host's avatar again and the status is back to `synced with 1 peer · live`**, while the host is still in test.md. It stays that way, and an `/embed` there changes nothing. No caret comes back, and no content | Same | `h-idle-20s-*-peer` | fails (failure 2) |
| The other side closes its tab | "waiting for a peer", no ghost caret | Same | n/a | passes |

### What failed or looked wrong, ranked

1. **A host reload loses the peer's latest words, on both sides, under Can edit** (both browsers).
   Steps: the host shares with Can edit and the peer joins. The peer
   types a sentence at the end of item 1. Half a second after the last
   key, the host presses F5. Or: the peer keeps typing at an ordinary
   speed while the host reloads. After the reload, the words typed in
   the last ~0.5–1 s before the reload are gone from the host and from
   **the peer's own screen** ("peer wrote this vng79." becomes "peer
   wrote"). Once, the peer was also shown the banner "sharing.md
   changed elsewhere while you were editing it. Your version is kept as
   …". A reload 1.5 s or more after the last key loses nothing. Can
   comment is not affected.
   Shots: `e-before-*-peer`, `e-reloaded-*-{host,peer}`, `e-typed-through-*-peer`.
2. **About 10 s after the host leaves the shared note, the peer shows it back** (both browsers, both rights).
   Steps: share and join. The host opens test.md, or its settings file,
   and then test.md. For about 8 s the peer correctly shows no host
   avatar and "1 peer elsewhere in the share". From about 10 s on, the
   host's avatar is back in the peer's title bar and the status reads
   `synced with 1 peer · live`, with no "elsewhere", for as long as the
   host stays away. No caret and no content come back. This is the
   maintainer's "both editors showed the other peer as connected" in its
   current form. It is not caused by the `/embed`; it is time. The
   reverse direction (the peer away, the host watching) holds for 20 s.
   Shots: `h-idle-20s-*-peer`, `a-embedded-*-peer`.
3. **Chromium, Can comment: a commenter's caret is not drawn after its suggested words.**
   Steps: share with Can comment and join. The peer clicks at the end of
   item 1 and types a sentence. On the host, the peer's caret soon sits
   at the left edge of the line below, by the "Suggested by" bar,
   instead of after the yellow words. Firefox draws it right.
   In both browsers, with two commenters, one draws the other's caret at
   the start of its *own* suggestion, in another item, not after the
   other's words. The positions seem to ignore suggested text the
   viewer does not hold. After a host reload, Chromium drew the peer's
   caret at the end of item 3 while the peer was in item 2.
   Shots: `b-suggest-caret-chromium-host` against `b-suggest-caret-firefox-host`, `f-*-peer1`.
4. **A commenter's Enter inside its suggestion is not a new item on the host** (both browsers).
   Steps: Can comment. The peer types at the end of item 1, presses
   Enter, and types a word. The peer sees a new list item 2. The host
   sees the word glued, in bold, to the start of the old item 2, with
   one list item fewer. The host would accept something the peer did not
   write. This looks like the suggestions feature rather than the
   boundary.
   Shots: `b-split-*-{host,peer}`.
5. **A file fence typed while live loses its name in the host's own note** (both browsers, both rights).
   Steps: share and join. The host clicks the end of item 3, presses
   Enter twice, types ```` ```src/demo/sharing.ts ````, and presses
   Enter. The host's fence shows the file at first, but the note's
   Markdown holds `` ```\n``` ``. After test.md and back, the host's
   fence is an empty `text` fence. The peer correctly gets nothing.
   Without a share, the same keys keep the name and the file's text.
   Shots: `c-fence-*-host`, `c-host-back-*-host`.
6. **The first peer sees a second peer's caret only 8.5–10 s after it joins** (both browsers, both rights in Firefox, mostly Can comment in Chromium).
   The host and the newcomer see everyone at once. Each peer's status
   says "synced with 1 peer" with three people in the note. That is
   true of its connections, but a person counts two others.
   Shots: `f-*-peer1`.
7. Smaller things:
   - The caret name labels sit over the text of the line above (all shots with a caret).
   - The suite's `typeAt` (lib.mjs) clicks another person's caret label
     when it is at the paragraph's end, and then types on the wrong line.
     This is a harness bug that can fake an editor failure.
   - After the host came back from the settings file, its note showed an
     empty paragraph (`¶`) after the list (`a-back-chromium-host`).

The first pass's failures, retried: the fence leak (1) is fixed. The
peer's *Create new file* (2) is fixed, both rights. The reload's dead
share and ghost caret (3) are fixed, and the pending suggestion
survives; the new reload issue is failure 1 above. The Chromium
commenter caret (4) is partly fixed: it follows at first, then is drawn
at the bar. Finding the note by name (5) is fixed. Firefox two peers'
carets (6) now appear, but only after 8.5–10 s. The status while away
(7) now says "elsewhere", but only for the first ~10 s of the host's
absence.

Verdicts: **Item 1**: clean in Firefox. In Chromium the join and live
are clean, but under Can comment the peer's caret on the host is drawn
by the suggestion bar instead of after its words (3). **Item 5b**: the
grant boundary holds in both browsers and both rights: no content, no
caret and no envelope byte of an ungranted file, in the maintainer's
exact sequence, a live fence and the peer's own files. It still fails
on presence: about 10 s after the host leaves, the peer shows it back
in the note (2). A host reload under Can edit drops the peer's
last words on both sides (1).

## live-boundary, third pass (2026-10-30)

Third acceptance subagent (Opus), `wip/live-boundary` at `998885f`, own
dev server on 5190. I did not read the stream's code, note or diff. The
setup is the same as the second pass: two contexts over the dev server's
relay (the host on `?ws`, the peer on `?join&ws`, a third context for a
second peer). The host shares through *Share this note…*. The peer pastes
the link into the title bar with a real Ctrl+V of its own clipboard.
Navigation is through the title bar. Input is real keys, clicks and
pastes. Firefox profiles were on tmpfs.

Scenarios: `src/typescript/markdown-editor/scenarios/accept3-live-boundary.scenario.mjs`
(not committed; `pnpm scenarios --browser chromium|firefox --grep acc3-`).
It reuses the second pass's helpers: envelopes on the peer's live ports
(read only), and visual caret checks in pixels. **F5:** Playwright's
`keyboard.press('F5')` reaches the page, not the browser's shortcut, so it
never reloaded. Every "F5" below is `page.reload()` at the same moment.
The log names which was used.

Each scenario ran twice in Chromium and once in Firefox, with the same
results each time. Chromium: 16/22 scenarios clean. Firefox: 16/22. The
failures are the same in both. Full-size pictures are under the package's
`tmp/scenarios/<browser>/acc3-*/`. The shots named below are
`shots/m3-accept3-live-boundary-<name>-<browser>.png`, downscaled 50%.

| Case | Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|---|
| (1) Host away 30 s | Share (comment, edit) and join. Host opens test.md by the title bar and does nothing for 30 s. The peer is sampled every 2 s. Then the host returns by the title bar and types | All 15 samples: `… · 1 peer elsewhere in the share · live`, no avatar, no caret. The host reads `… · away from the live note`. Back: caret, avatar and plain `synced with 1 peer · live` on the peer **104 ms** after the host opened sharing.md. The host's words reach the peer with its caret after them | Same (105 ms) | `away-30s-{peer,host}`, `away-back-peer` | **passes** (second-pass failure 2 fixed) |
| (2) Host reload, Can edit | Peer types at the end of item 1; host reloads **0.5 s after the last key**. Repeated in item 2, then item 1 again. Then the peer types at 60 ms a key and the host reloads 1.2 s in. Then both type | Nothing lost on either side in all 4 reloads, including every key typed through the reload. Share back and live each time, carets both ways, no "changed elsewhere" banner. The peer's later words reach the host with the caret after them, and the host's reach the peer | Same | `reload-through-edit-{host,peer}` | **passes** (second-pass failure 1 fixed) |
| (2) Host reload, Can comment | The same, with each sentence a pending suggestion | Every suggestion survives all 4 reloads as a suggestion, with nothing lost. The typed-through sentence is whole and pending on the host | Same | `reload-comment-host`, `reload-through-comment-host` | **passes** |
| (3) Commenter caret, 6 samples | Can comment. The peer types 36 characters at the end of item 1 in 6 chunks; the host is checked after each chunk | 6/6: the caret is drawn 1 px after the suggested words | 6/6 | `caret-sample6-host` | **passes** (second-pass failure 3 fixed) |
| (3) Two commenters | Then a second commenter joins. Once its note has settled, peer 2 types in item 2 and peer 1 in item 3, both as suggestions, then each types more | Each draws the other's caret right after the other's newest words, in the right item, and so does the host | Same | `caret-two-peer1`, `caret-two-peer2` | **passes** after settling. Typing at once fails (failure 1) |
| (4) Live fence | Host, after item 3: Enter, Enter, `` ```src/demo/sharing.ts ``, Enter. Then the host types in item 3. Under Can edit, the peer clicks into its fence and types. The host goes to test.md and back | Host: the Markdown keeps `` ```src/demo/sharing.ts `` at once, after typing past it, and after test.md and back, and the fence shows the file. Peer: a fence whose tab is named `src/demo/sharing.ts`, with an empty, read-only body (`contenteditable=false`). Nothing of the file reaches the peer's screen, Markdown or any envelope. The host's later words reach the peer | Same | `fence-typed-{host,peer}`, `fence-back-host` | **passes** (second-pass failure 5 fixed). See failure 2 for the fence's name field |
| (5) Second peer | Share (comment, edit) and join, then a third context joins | Peer 1 draws peer 2's caret **309–509 ms** after peer 2's note opens. The host and peer 2 draw everyone within 3 s. All three statuses read `synced with 2 peers · live` and show two avatars. Text and carets are right; peer 2's caret goes when its tab closes | Same (306–311 ms) | `second-three-{peer1,host}` | **passes** (second-pass failure 6 fixed) |
| (6) 5b, exact sequence, both rights | Share and join; the peer suggests or types in item 1. Host opens its device settings file (settings mode, *Open the settings file*) and types. Host opens test.md, types, `/embed` YouTube, a second `/embed` in a row, an `/embed` in a list item. The peer types meanwhile. Host returns by the title bar and types | At every step the peer's note is unchanged, character for character. It shows "elsewhere", no avatar and no caret either way. Nothing of the settings file, test.md or the URLs reaches its screen, its Markdown or any envelope. Back: both of the peer's sentences are on the host, carets return both ways at once, and the caret sits after the words | Same | `5b-settings-comment-peer`, `5b-embedded-comment-peer`, `5b-embedded3-edit-peer`, `5b-back-edit-{host,peer}` | **passes** |
| (6) Item 1 again | Share (comment, edit); the peer pastes, Enter, and touches nothing else | Settles. The field reads `sharing.md` and the reopened dropdown has no "Joining…". Both sides are live, and both carets are drawn on both sides 0.85–0.9 s after the note opens. Clicking and typing are followed on the other side | Same (0.73–0.77 s) | `1-settled-{host,peer}` | **passes** |
| Neighbour: the commenter's Enter in its suggestion | Can comment: the peer presses Enter at the end of its suggestion and types | The host shows one item fewer, with the word glued to the old item 2 | Same | `enter-other-stream-host` | known; belongs to another stream (not counted) |

### What failed or looked wrong, ranked

1. **A second peer that types as soon as the note opens types at the note's end, not where it clicked** (both browsers, both rights, 3/3 runs in Chromium and 1/1 in Firefox).
   Steps: the host shares and peer 1 joins. A third context pastes the
   link into its title bar, presses Enter, and as soon as the note's
   text is there clicks at the end of item 2 and types a sentence. The
   sentence lands in a new paragraph after the list, on peer 2 and on
   everyone else. In Chromium its first key or two are also lost
   (" first wrote…" became "irst wrote…"). Peer 1's caret is drawn there
   too. With a pending suggestion from peer 1 in the note, the same
   happens, so the words are not where peer 2 typed them and the carets
   cannot be "in the right item". Waiting 0.5 s or more after the note
   opens fixes it (3/3 at 500, 1000 and 2000 ms). The first peer typing
   at once is fine. Once, the click hit "Element is not attached to the
   DOM": the note's paragraphs were redrawn just after the join.
   Shots: `firstkeys-peer2-*`, `firstkeys-host-*`.
2. **The fence's name is a field the peer can type in, and an editor's rename repoints the host's fence to any host file** (both browsers).
   Steps: Can edit. The host types the live fence above. The peer clicks
   the name in its fence's tab and selects all. It types `test.md`. It is
   offered *Create new file*, *Save as* and *Rename to*. It presses
   Enter. The host's note now reads `` ```test.md `` and the host's
   fence shows the host's own test.md. **Nothing of test.md reaches the
   peer** (screen, Markdown and envelopes checked against three samples
   of its text), so the boundary holds. Still, a guest can make the
   host's note show any file of the host's by guessing its path. Under
   Can comment the same keys change only the commenter's own copy
   (`` ```test.md `` on the peer, unchanged on the host). There is no
   suggestion, and the copies silently differ. The same field also offers
   a commenter *Create new file*, *Save as* and *Rename to*, which the
   title bar no longer does.
   Shots: `fence-rename-peer-*`, `fence-renamed-{host,peer}-*`.
3. Smaller things:
   - The peer's note shows an empty trailing paragraph (`¶`) after the
     list (`away-30s-peer-*`, `firstkeys-*`). It is not in the host's
     view at the start.
   - The status says `synced with 1 peer · … · 1 peer elsewhere in the
     share`. That is honest, but it reads as two people. A person might
     expect "1 peer, elsewhere".
   - `keyboard.press('F5')` does not reload in Playwright (harness
     limit), so the reload cases use `page.reload()`.

The second pass's failures, retried: (1) the reload losing words: fixed,
both rights, both timings. (2) The host shown back after ~10 s: fixed (30
s clean, back in ~0.1 s). (3) The commenter caret: fixed (6/6, both
browsers, two commenters right once settled). (5) The fence losing its
name on the host: fixed. (6) Peer 2's caret late on peer 1: fixed
(~0.3–0.5 s). (4) The commenter's Enter belongs to another stream and
still fails.

Verdicts: **Item 1**: clean in both browsers. A second peer typing the
instant its note opens types at the note's end (failure 1). **Item 5b**:
clean. Content, carets, presence and the wire hold in the exact sequence,
both rights and both browsers, with 30 s away, reloads and a live fence.
The peer-editable fence name (failure 2) leaks nothing but lets a guest
repoint the host's fence.

## focus (2026-10-30)

Acceptance of `wip/focus` at 39d3c95, played as the maintainer. Own dev
server on port 5181 (unit `wt-focus-accept-dev`); Playwright with real
keys, clicks, wheel scrolls and pastes (`navigator.clipboard.writeText`
then Ctrl+V, granted in Chromium, allowed in Firefox). Chromium, and
Firefox on fresh tmpfs profiles (`/dev/shm/ff-profile-accept-focus-*`).
A person's pause of 150 ms follows each click: in Chromium a key sent
0 ms after a click acts on the old selection, on any note, base too
(the builder's note says the same). Probes:
`src/typescript/markdown-editor/tmp/accf/*.mjs`; full-size shots
`tmp/accf/shots/`. New scenarios:
`scenarios/accept-focus.scenario.mjs` (not committed). I did not read
the stream's source, note or diff before finishing.

Item (F3/G4 of the chrome passes): "On load, test.md scrolls to the
Virtual filesystem code block and that block's tab field takes the
focus. Click the end of 'This editor supports Markdown syntax.', Enter,
Alpha., wait 1.5 s, reload; click the same place, Enter, type: the keys
go into the code block's tab field." Expected: on load nothing in a note
takes the focus or scrolls; a click places the caret; a typed fence
still focuses its field.

Suite: `accept-focus` 3/4 in Chromium, 3/4 in Firefox (the failures
are F1 and F2 below). The whole suite, both browsers: the builder's
`focus-*` pass. Elsewhere, alone: `menu-label` and `commands-actions`
fail in Chromium (see F4), `share-join` fails in both (the peer's empty
title bar, known since the chrome passes). Firefox's run broke after
`focus-empty-fence-reload` ("browser has been closed") and the
scenarios after it errored; each passes alone.

| Case | Steps | Chromium | Firefox | Shots | Verdict |
|---|---|---|---|---|---|
| The maintainer's steps | `test.md` loaded; watch 3 s; click the end of "This editor supports…", Enter, `Alpha.`, 1.5 s, reload; watch 4 s; the same click, Enter, `Beta line here` | On load and after the reload the note holds the focus, caret at the title's start; no tab field, nothing scrolled (`.mac-body` 0). Beta under the line, above Alpha; the tab still reads `src/App.tsx` | same | `1-reloaded-no-steal-chromium`, `1-beta-lands-chromium`, `-firefox` | passes |
| Reload, the caret elsewhere | (a) caret at the end of "Lazily-loaded…", type, reload, click "Reference and change files…", Enter, type; (b) caret inside the python code, type, reload, click the top line, Enter, type; (c) focus left in the `src/App.tsx` tab field, reload, click, type | Each reload opens at the top, the note focused at its start; each click and typing lands where clicked; the tabs are untouched | same | `2-caret-far-down-reload-click-chromium`, `2-caret-in-code-reload-click-firefox` | passes |
| An empty fence saved | Under "This editor supports…": Enter, ` ``` `, click out on "Use…", 1.5 s, reload; click, type; a click into the empty block's code, type | The fence is saved (6 of 6 reloads kept it, with the dot "Saved"); no field takes the focus; keys land where clicked; the block takes `x = 1` when clicked into | same | `3-empty-fence-reloaded-firefox`, `3-empty-fence-click-type-chromium` | passes |
| A note that starts with a code block | (a) `test.md` given a fence above its title (click the title's start, Home, Enter, ↑, ` ```py `, Enter, Enter, code), reload; (b) title bar *Create new file* `first-xxxx.md`, ` ```js `, Enter, Enter, `let first = 1`, a click below, `After the block.`; then `sharing.md` and back through the title bar | (a) on load: the note holds the focus (after the block); click and type land. (b) **The block's tab field takes the focus on opening and keeps it; typing goes into it (`jsHello`, `pyHello`), with its Save as / Create / Rename menu open over the note's text** | (a) same; (b) same failure | `4-code-first-reloaded-firefox`, `4-code-first-by-title-bar-focus-chromium`, `4-code-first-keys-in-tab-chromium`, `-firefox`, `4-dropdown-over-text-chromium`, `4-click-picks-file-chromium` | fails (F1) |
| Another note through the title bar, and back | `test.md` → `first-xxxx.md` → `sharing.md` → `test.md`, watch 4 s each; click, type | `test.md` and `sharing.md`: the note focused at its start, no scroll; keys land where clicked. A code-first note: F1 | same | `5-test-by-title-bar-chromium`, `5-sharing-by-title-bar-chromium` | passes but for F1 |
| Typing ` ``` ` | Under a line, Enter, ` ``` `; also ` ```python `, Enter, Enter, `print(1)`; in a list item; in a quote | The new block's field takes the focus with its menu (Create new file, Open file…); `python` asks for a file name ("filename.py (or Enter for an unnamed py"), a second Enter puts the caret in the code: ` ```py ` / `print(1)`. List and quote: the field takes the focus | same | `6-fence-focuses-field-chromium`, `-firefox`, `9-fence-in-list-firefox` | passes |
| Front matter | *Create new file*, paste `---/title/tags/---/Body text here.`; `sharing.md` and back; click the body, type; click the front matter, then the body, type. `test.md` given front matter (paste at the title's start), reload, click, type | Shown as one quiet line; on opening and on reload the note holds the focus after it; clicks and typing land; nothing else takes the focus | same | `7-front-matter-by-title-bar-chromium`, `7-front-matter-reloaded-firefox` | passes |
| The comments panel, 1400 wide, `test.md` | Load, watch 3 s; caret at the end of "Use /settings…"; click alice's comment in the panel (1200, 211); wheel back to the top; click the end of "This editor supports…"; type | Load: the note holds the focus at its start, nothing scrolled, the panel shows the comment. The card scrolls the note to the comment's passage (about 15 000 px down) and the focus goes to `body`. **After the wheel and the click, the caret stays where it was before the card (after "a completion") and the keys land there** (4 of 4 runs) | The click places the caret; keys land | `8-panel-load-chromium`, `8-card-clicked-chromium`, `8-card-then-click-keys-at-old-caret-chromium`, `8-card-then-click-keys-land-firefox` | fails in Chromium (F2) |
| Typing on load, no click | Load `test.md`, type `Z` | Goes into the title, at its start (`` # `Z@joinezco/… ``) | same | `9-typed-on-load-no-click-chromium` | observation (F3) |

### Failures, ranked

1. **F1. A note that starts with a code block, opened through the title
   bar: the block's tab field takes the focus, and what you type goes
   into it.** Both browsers, every time. Steps: title bar, type
   `first-x.md`, ↓ to *Create new file*, Enter; type ` ```js `, Enter,
   Enter, `let first = 1`; click below the block, type `After the
   block.`; open `sharing.md` through the title bar, then `first-x.md`
   again. The `js` tab field holds the focus (3 s watched; same for
   `test.md` with a fence above its title, opened from another note).
   Type `Hello`: the tab reads `jsHello`, and its menu (*Save as
   "jsHello"*, *Create new file*, *Rename to*) opens over the note's
   first lines. Worse: type `Q`, Backspace (the menu now lists files),
   then click the end of `After the block.`, where you meant to type: the
   click lands on the menu's file row, the block now shows
   `docs/gap-analysis-and-platform-rfc.md`, `let first = 1` is gone from
   the note, the field keeps the focus and ` Kappa` goes into it. The
   load path for the same note passes (the note gets the focus, after the
   block); only opening through the title bar fails. Shots
   `4-code-first-by-title-bar-focus-chromium`,
   `4-code-first-keys-in-tab-chromium`, `-firefox`,
   `4-dropdown-over-text-chromium`, `4-click-picks-file-chromium`.
   Scenario `accept-focus-code-first-note-by-title-bar`.
2. **F2. Chromium: after a click on a comment in the panel, a click in
   the note does not move the caret; typing lands at the caret from
   before.** Steps (1400 × 900, `test.md`): click the end of "Use
   `/settings` to configure…"; click alice's comment text in the panel
   (the note scrolls down to the comment's passage, the focus goes to the
   page); scroll back to the top with the wheel; click the end of "This
   editor supports Markdown syntax."; type ` Phi`: it lands after "to
   trigger a completion". The caret stays at 161 for at least 600 ms
   after the click; 4 of 4. Leaving the note by a click on blank page, by
   the title bar and Escape, or by the outline does not do it; only the
   comment card. Firefox: correct. Shots
   `8-card-then-click-keys-at-old-caret-chromium`,
   `8-card-then-click-keys-land-firefox`. Scenario
   `accept-focus-comment-card-then-click`.
3. **F3 (observation, the lead's call).** On load and on opening a note,
   the note itself holds the focus with the caret at its start (in the
   title), not drawn where the eye would look. Typing without a click
   goes into the title (`` # `Z@joinezco/markdown-editor` ``). Nothing
   scrolls and no field takes it, so the item's words are met; whether
   "nothing in a note takes the focus" should mean the note too is for
   the maintainer. Shot `9-typed-on-load-no-click-chromium`.
4. **F4 (harness, the suite).** `chrome.scenario.mjs` `menu-label` and
   `commands-actions` fail in Chromium alone: their opening clicks the
   heading, presses Ctrl+End and Enter 0 ms apart, and in Chromium the
   text then goes to the note's start (`# XYZSharing a note, live`, 3 of
   3). With 150 ms between the keys it lands at the end (3 of 3);
   Firefox is fine either way. A person is never that fast; the
   scenarios want the builder's 80 ms hold. Probe `tmp/accf/own.mjs`.
   Whether this passed on the base (where the note perhaps did not hold
   the focus on load) I did not check.
5. **Smaller.**
   - My scenario's reload once lost what was typed in Firefox (1 of 4):
     the runner's init script rewrites the seed files on each load, and
     my sessionStorage put-back lost the race. A marker word now tells
     that from a lost fence. Not the editor (12 of 12 kept in probes
     without the runner).
   - ` ``` ` at the end of a list item makes an empty item, then the
     fence nested under it (`*  \n\n  ```…`).

Verdict: the maintainer's item is fixed in both browsers (load, reload,
the caret elsewhere, an empty fence, front matter, a typed fence). It
fails on two neighbours: a code-first note opened through the title bar
(F1, both browsers) and a click after the comment card (F2, Chromium).
## live-components (2026-10-30)

Acceptance of `wip/live-components` at `05cc081`, by an Opus subagent that
did not read the stream's code, note or diff before finishing its own
attempts (the note was read afterwards, only to compare claims). Own dev
server on 5192. Two browser contexts per scenario through the harness's
`?ws` relay: the host on `?ws` (demo vault, `sharing.md`), the peer on
`?join&ws`; the host shares through *Share this note…* (Tab, ↓ to the
right, Enter), the peer pastes the link into the title bar's field (a
real Ctrl+V of the page's own clipboard, both engines) and Enter. All
input is real keys, clicks and pastes; `window.editor` was only read.
Known and not judged here: the peer's title bar field stays empty after
the join.

The scenarios are `src/typescript/markdown-editor/scenarios/accept-live-components.scenario.mjs`
(the runner only loads `*.scenario.mjs`) and `scenarios/accept-components.mjs`
(the components and how a person types each), left untracked in the
worktree for the lead. Run: `pnpm scenarios --url http://127.0.0.1:5192/
--browser both --grep <a5|a2|hostile|split|fm|keys|replace|matrix>`. Full
size pictures: `tmp/scenarios/<browser>/accept-*/`; what each side read:
`tmp/accept/<browser>/*.json`.

Driving notes (mine, not the editor's): a key pressed within a few ms of
a click acts on the old selection (the browser's `selectionchange` is
async), so the scenarios pause 200-300 ms after a click as a person does;
a first run without the pause gave false failures on item 2's keyboard
steps and once put the peer's items 4/5 in the trailing paragraph. The
fence field keeps the focus after Enter on "Create new file" (its
dropdown reopens as one types), so the scenarios click into the code to
type; a language-only fence cannot be typed (the field offers files, not
languages: `ts` + Enter opened a search hit), so language fences were
pasted as Markdown. An image or a note embed typed as Markdown is
escaped, so both were pasted.

### Item 5a: every component, both sides

| item | what I did | Chromium | Firefox | shots | verdict |
|---|---|---|---|---|---|
| The report: items 4 and 5 | Can comment. Peer clicks the end of item 3, Enter, types, Enter, types. Host looks, presses ✓. | Host draws 4. and 5. as tinted items of the list, ✓/× after item 5; accepted: `4. …\n5. …` on both sides | same | `5a-list-suggested-*-{host,peer}`, `5a-list-accepted-*-host` | passes |
| Proposed file | Can comment. Peer: Enter Enter after the list, `/code` Enter, types `proposed-xxxx.ts`, Enter on "Create new file", clicks the code, types. Host ✓, then the title bar search for the name. | Host: a card "proposed-xxxx.ts · new file" with the code and ✓/×; accepted: the fence in both notes, the file in the palette's search, opened with the peer's text | same | `5a-file-suggested-*`, `5a-file-accepted-*-host`, `5a-file-palette-*-host` | passes |
| Name the host has | Same with `src/App.tsx` (keep yours; save theirs), `example.ts` (save theirs), `README.md` (keep yours). Then the host opens the original by the title bar. | Card says "a file of this name exists" (warning colour); ✓ opens a menu "Keep your src/App.tsx (its contents stay private)" / "Save theirs as src/App (conflict 83deba).tsx". Keep: the fence keeps the name with an empty body on both sides, the file untouched. Theirs: the fence renamed to the conflict copy on both sides, the copy holds the peer's text, the original untouched | same (two "conflict copy holds the text" misses were my check opening an older run's copy in the persistent profile; the right copy was listed) | `5a-exists-card-*`, `5a-exists-menu-*`, `5a-exists-theirs-*`, `5a-exists-keep-*` | passes |
| Bullet, ordered, task, lettered lists, depth 1 and 2 (Tab) | Each typed after the list (`- `, `1. `, `- [ ] `, `a. `, Enter, Tab for depth 2); Can comment: host sees, ✓, then again and ×; Can edit: peer makes one, then host makes one | Suggested: drawn as the list (nested, checkboxes, letters), ✓/× on the last item; accepted: same Markdown both sides; rejected: gone on both sides. Live both ways: same Markdown, same drawing | same | `5a-c-task-d2-*`, `5a-c-lettered-d2-*`, `5a-c-task-d2-live-*` | passes (8 × 2 modes) |
| List in a quote | `> ` then `- item` | as above | same | `5a-c-list-in-quote-suggested-*` | passes |
| Heading, quote | `## …`, `> …` | as above | same | | passes |
| Callout, folding callout | `/callout` Enter Enter + text; `> [!note]- Folded` | suggested: a tinted callout, but the icon is missing and ✓/× stand before the title (the stream's note records this); live: same both ways | same | `5a-c-callout-suggested-*`, `5a-c-callout-fold-live-*` | passes, looks wrong (minor) |
| Fence with a language | pasted ```` ```ts ```` fence | suggested: a card under "ts" (by design), ✓/× work. **Live: fails** when a fence already stands at that place: see failure 1 | same | `5a-fence-split-*` | **fails** (live) |
| Two adjacent fences | pasted ts + py fences | as above, same split | same | | **fails** (live) |
| Table | `/table` Enter, type in a cell | suggested: a table, ✓/× in an empty row; live both ways | same | `5a-c-table-*` | passes |
| Front matter | ↑ from the title into the YAML, End, Enter, `tags: shared-…`, Esc | live both ways: same YAML on both sides. **Suggested: the host cannot see it or press ✓**: see failure 2 | same | `5a-frontmatter-suggested-*` | **fails** (suggestion) |
| Link `[t](url)` | typed | passes both modes | same | | passes |
| Wikilink `[[` | `[[READ` Enter | the peer's vault is the shared note only, so its completion writes `[[READ]]` (the host's writes `[[README]]`); either way both sides agree | same | | passes (note: the peer cannot link to files it cannot see) |
| Link preview (URL on its own line), YouTube, YouTube + Vimeo in a row | typed, Enter | live: cards both sides; suggested: drawn as link text, the card only after ✓ (documented degradation), and ✓/× stand alone on the empty paragraph the Enter made | same | `5a-c-embed-youtube-suggested-*` | live passes; suggestion looks wrong |
| Embed in a list item | `- https://youtube…` | no card on either side (the editor draws cards for paragraphs only); both sides agree | same | | not the stream's (editor-wide) |
| Note embed `![[README.md]]` | pasted | live: embed both sides; suggested: plain text "README.md" | same | `5a-c-embed-note-suggested-*` | live passes; suggestion looks wrong |
| Image `![alt](https://…png)` | pasted | `<img>` both sides (broken: the sandbox has no web); suggested: the img with its alt | same | | passes |
| Footnote | `Claim[^1]`, Enter, `[^1]: …` | passes; suggested definition drawn as a plain paragraph | same | | passes |
| Inline math, math block | `$x^2$`; `/math` + TeX | live: KaTeX both sides; suggested: the TeX as raw text (`x^2`, a small `E = mc^2`) until ✓ (documented degradation) | same | `5a-c-math-suggested-*`, `5a-c-math-block-suggested-*` | live passes; suggestion looks wrong |
| Divider | `---` Enter | passes both modes | same | | passes |
| Bold, italic, strike, code | `**b** *i* ~~s~~ \`c\`` typed | passes both modes | same | | passes |
| Hostile peer, Can edit | Peer names a fence `.settings/global.yaml`, `../escape.md`, `.vault/evil.md`, `src/App.tsx`, types text. Host: OPFS walked for those names (read only), the title bar searched. | Nothing written anywhere (no file holds the peer's text; App.tsx unchanged, 20812 bytes). App.tsx: the host sees "a file of this name exists: not written" with ✓/×. The hidden and `../` names: the fence shows on the host with no notice; the palette finds only `sharing.md`'s fence line | same | `hostile-*` | passes |

Totals: matrix 60 scenarios per engine (30 components × suggest/live),
plus 6 item scenarios, 4 hostile, 5 fence-split, 1 front matter, 3
keys/replacement. Chromium and Firefox gave the same results everywhere.
Assertion misses that were my selectors (a fence suggestion is a card,
not CodeMirror; the front matter block already exists) are not counted
as failures above.

### Item 2: the suggestion controls

| item | what I did | Chromium | Firefox | shots | verdict |
|---|---|---|---|---|---|
| Look, light and dark, 1400 and 1000 | Peer (Can comment) types " plus a suggested tail" at the end of item 2 | Two small buttons ✓ × in one 45×22 pill (20×18 each) right after the tinted text, the suggester's hue as the pill's border, quiet in light and dark, inside the column at both widths | same | `2-one-*` | passes |
| Keyboard | Host clicks the end of item 2's text, End, ↓, →, ←, Esc; again ↓ Enter | ↓ focuses ✓ (ringed), → moves to × (red ring), ← back, Esc returns the caret to the paragraph's end; ↓ Enter accepts, the peer's pending marks clear | same | `2-key-down-*` | passes |
| Mouse | ✓ and × pressed throughout the matrix | works | same | | passes |
| Two suggestions on one line | Peer types " first-tail" at the end of item 1, pauses, clicks after "Share it", types " second-mid" | Two pills, each after its text; the titles say the chain ("Accept suggestion by X, with X's “first-tail” it was made on", "Reject, with … “second-mid” made on it"); × on one and ✓ on the other leave one in the note on both sides. At 1000 the end-of-paragraph pill wraps to a line of its own under the text | same | `2-two-on-line-*` | passes; the later insertion is chained to the earlier although they do not touch (see list) |
| Chained suggestion | Peer selects "text." by Shift+← ×5 and types "words", pauses, types " and then more" | one suggestion: "text." struck, "words and then more" inserted, one pill; ✓ gives `… tints each writer's words and then more` on both sides | same | `2-chained-*` | passes |
| Replacement alone, 1400 and 1000 | Shift+← ×5, "words", ✓ | `…writer's words` on both sides | same | | passes |

### What failed or looked wrong, ranked

1. **A fence pasted just before another fence reaches the other side
   split in two, and stays split: the two notes disagree.** Can edit.
   Peer: click the end of item 3, Enter, Enter, paste
   ```` ```ts\nconst fromPeer = 1\n``` ````. Host: click the end of item
   3, Enter, Enter, paste ```` ```ts\nconst fromHost = 2\n``` ````. After
   13 s the host holds `fromHost` then `fromPeer`; the peer holds three
   fences, ```` ```ts\nconst from\n``` ````, ```` ```ts\nHost = 2\n``` ````,
   `fromPeer`, drawn as three tabs. Reversed (the host pastes first, the
   peer second), the **host**, the replica that writes the file, holds the
   split text. Not caused by where the other caret stands; without the
   existing fence it does not happen. Both engines, every run (also the
   matrix's `code-lang` and `code-two`). Shots
   `5a-fence-split-*-{host,peer}`, `5a-fence-split-reverse-*-host`.
2. **A suggested property is invisible to the host and its ✓ cannot be
   pressed.** Can comment. Peer: click the title, Home, ↑ (into the YAML,
   which holds only `id`), End, Enter, types `tags: shared-…`, Esc. The
   peer sees "tags shared-…" above the title. The host sees nothing: the
   suggestion is drawn inside the resting front matter block, 0 px high,
   and the controls sit under the title (`elementFromPoint` at ✓ is the
   H1; a click times out, "h1 intercepts pointer events"); ↑ from the
   title does not open the block either, and ↓ does not reach ✓. The
   stream's note marks the front matter suggestion "works"; the
   difference may be a properties line that shows at rest (here only
   `id`, which is hidden). Both engines. Shots
   `5a-frontmatter-suggested-*-{host,peer}`.
3. **Suggested rich inline content is drawn as its source, not as itself**
   (the stream documents this as degrading honestly; the maintainer asked
   for every component to render as expected): inline math as `x^2`, a
   math block as small raw TeX, an own-line URL (YouTube, Vimeo, a
   preview) as a blue link, a note embed as the text "README.md". After
   ✓ each renders properly on both sides. Steps: Can comment, peer types
   `Area is $x^2$ here` / `/math` + `E = mc^2` / a YouTube URL + Enter /
   pastes `![[README.md]]` after the list. Shots
   `5a-c-math-suggested-*`, `5a-c-math-block-suggested-*`,
   `5a-c-embed-youtube-suggested-*`, `5a-c-embed-note-suggested-*`.
4. Placement of the controls for some blocks: an own-line URL typed with
   Enter puts ✓/× alone on the next (empty, suggested) paragraph; a
   suggested callout has no icon and ✓/× before its title (recorded by
   the stream); a table's ✓/× float in an empty row; at 1000 px the pill
   after a paragraph's last word can wrap onto a line of its own.
   Shots `5a-c-callout-suggested-*`, `5a-c-table-suggested-*`,
   `2-two-on-line-*-1000-*`.
5. Two insertions that do not touch are chained: typing " second-mid"
   after "Share it" once " first-tail" is pending at the paragraph's end
   makes the first depend on the second (rejecting "first-tail" rejects
   "second-mid" too, as ×'s title says). Legible, but a maintainer may
   expect two independent suggestions. Shots `2-two-on-line-*`.
6. Hidden and `../` fence names under Can edit are refused silently: the
   host sees the fence with no word that its file was not written (the
   existing-file case does say "not written"). Nothing reached the vault.
   Shots `hostile-settings-*`, `hostile-escape-*`.
7. Outside the stream, noticed on the way: Enter on "Create new file" in
   a fence's field leaves the focus in the field (typing goes on into the
   name); a language cannot be chosen in the field (typing `ts` and Enter
   opens a file search hit into the fence); a URL in a list item gets no
   card; once in ~7 Chromium runs, keys typed immediately after the join
   and a click went into the trailing empty paragraph (a timing race, not
   reproduced with a person's pause).

Verdicts: item 5a **failing** (adjacent fences diverge between replicas;
a suggested property cannot be seen or accepted; rich inline suggestions
drawn as source); the maintainer's exact report (items 4 and 5, a
proposed file, an existing name) passes in both engines. Item 2
**clean**.

## live-components, second pass (2026-10-30)

Second acceptance of `wip/live-components` at `43066f0`, by an Opus
subagent that did not read the stream's code, note or diff. Own dev
server on 5192; two contexts per scenario over the harness relay (host
`?ws` on `sharing.md`, peer `?join&ws`), the host sharing by *Share this
note…*, the peer pasting the link (a real Ctrl+V) into the title bar.
Real keys, clicks and pastes only (fences and `![[README.md]]` pasted
from the page's own clipboard with Ctrl+V); `window.editor` only read.
Every case in Chromium and Firefox.

Scenarios: `src/typescript/markdown-editor/scenarios/accept2-live-components.scenario.mjs`
(new, left untracked for the lead; tags `a2-fences`, `a2-fences-same`,
`a2-fm`, `a2-rich`, `a2-pill`, `a2-enter`, `a2-hostile`, `a2-wrap`,
`a2-wrap-probe`, `a2-wrap-one`), plus the first pass's
`accept-live-components.scenario.mjs` (tags `a5`, `a2`) rerun unchanged.
Run: `pnpm scenarios --url http://127.0.0.1:5192/ --browser both --grep <tag>`.
Full-size pictures under `tmp/scenarios/<browser>/accept2-*/`, what each
side read under `tmp/accept2/<browser>/*.json`. Shots below are
`shots/m3-accept2-live-components-<name>.png`.

### Item 5a, the first pass's failures retried

| case | steps | Chromium | Firefox | shots | verdict |
|---|---|---|---|---|---|
| Fences pasted beside an existing fence | Can edit. A pastes ```` ```ts ```` after the list (end of item 3, Enter, Enter, Ctrl+V); B then pastes a fence just before it (same place) or just after it (click into A's code, Ctrl+End, ↓↓, Ctrl+V); A = peer then host, and host then peer; B's fence `py`, and again `ts` (the first pass's case). After 3 s and 11 s: whole Markdown compared; then A types `// more` into its fence | Same Markdown both sides in all 6 orders, two whole fences (drawn as two tabs of one group), the later typing lands in the right fence on both sides | same, all 6 | `fences-chromium-*`, `fences-same-firefox-*` | **passes** (fixed) |
| Front-matter property suggested | Can comment. Peer: click the title, Home, ↑ (into the YAML), End, Enter, `tags: shared-…`, Esc. Host looks; then clicks the title, Home, ↑, Enter | Host: a tinted "properties" card at the top with `id` and the new `tags` line marked, ✓/× at its right; ↑ from the title's start focuses ✓ (ringed); Enter accepts; same front matter both sides, nothing pending | same | `fm-suggested-*`, `fm-check-focused-chromium-host`, `fm-accepted-firefox-peer` | **passes** (fixed); see list 4, 6 |
| Inline math suggested | `Area … is $x^2$ here` | Host draws KaTeX x² in the tint, pill after "here"; ✓ gives the same | same | `math-inline-suggested-chromium-host` | passes (fixed) |
| Math block suggested | `Formula …`, Enter, `/math` Enter, `E = mc^2`, Esc | Host draws the KaTeX display in the tint, pill at the block's bottom left; the peer shows its own source `$$ E = mc^2 $$` while its caret stands after it, KaTeX once it clicks elsewhere | same | `math-block-suggested-chromium-*`, `math-block-caret-away-firefox-peer` | passes (fixed) |
| YouTube URL suggested | URL typed, Enter | Host draws the link and the player card ("YouTube … at 0:04, loads … when pressed") tinted, pill after the URL | same | `youtube-suggested-*` | passes (fixed) |
| ogp.me URL suggested | `https://ogp.me/`, Enter; host waits 8 s | **Host draws a blue link only, no preview card, until ✓**; the peer draws the card for its own suggestion; after ✓ the card on both | same | `ogp-suggested-*`, `ogp-accepted-chromium-host` | **fails** (as before; may be deliberate, see list 2) |
| Note embed suggested | `Embedded …`, Enter, paste `![[README.md]]` | Host: a small tinted chip "README.md" with the pill, not the embedded note; after ✓ the full embed. Peer (whose vault lacks README) shows "README.md (not written yet)" | same | `embed-suggested-chromium-*`, `embed-accepted-chromium-host` | partial: named, not drawn (list 3) |
| Pill: callout | `/callout` Enter Enter, text; 1400 and 1000, light and dark | Callout drawn with its icon, pill right after the title text | same | `pill-callout-*` | passes (fixed) |
| Pill: new table | `/table` Enter, `Cell …` | Table drawn tinted, pill after the first cell's text | same | `pill-table-*` | passes (fixed) |
| Pill: row added to the host's table | Host makes a table (live); peer clicks its last cell, End, Tab, types `Row …` | The new row drawn tinted under the table, pill after its text; ✓ gives the row in the host's table on both sides | same | `pill-row-*` | passes |
| Pill: URL line then Enter | `https://example.org/…`, Enter | Pill right after the URL on its line (no longer alone on the empty paragraph) | same | `pill-url-enter-*` | passes (fixed); see list 5 |
| Enter inside one's own suggestion, then a word | Can comment. Peer: end of item 3, Enter, `Fourth item here …`; then (a) Enter at its end or (b) ← back to after "Fourth item", Enter; types `Fifth…`. Host looks, ✓ | Host draws items 4 and 5 as two tinted list items, nothing bold, pill after item 5; ✓: `4. Fourth item here …`/`5. Fifth…` (a), `4. Fourth item`/`5. Fifth… here …` (b), same Markdown and five items on both sides | same | `enter-*` | **passes** (fixed) |
| Hidden and outside fence names | Can edit. Peer: after the list `/code`, names `.settings/global.yaml` or `../x.md`, Enter, clicks the code, types a marker. Host: OPFS walked (read only) for any file holding the marker; title-bar search | Nothing written anywhere. Host sees above the fence "`.settings/global.yaml` a hidden path: not written" / "`../x.md` not a path in the vault: not written" with × to put the notice away. The peer is told nothing | same | `hostile-*` | **passes** (fixed); see list 7 |
| The maintainer's report: items 4 and 5 | First pass's scenario unchanged | Tinted items 4 and 5 in the list, ✓ gives `4.`/`5.` both sides | same | `5a-items-*` | passes |
| Proposed file | same | Card "proposed-….ts · new file" with ✓/×; accepted: the file in the host's search, opened with the text | same | `5a-file-*` | passes |
| Existing name (App.tsx keep/theirs, example.ts theirs, README.md keep) | same | "a file of this name exists"; ✓ opens "Keep your src/App.tsx (its contents stay private)" / "Save theirs as src/App (conflict …).tsx"; the original never overwritten | same | `5a-exists-*` | passes |

### Item 2, the controls

| case | steps | Chromium | Firefox | shots | verdict |
|---|---|---|---|---|---|
| Look and keys, 1400/1000, light/dark (first pass's scenario) | Peer suggests " plus a suggested tail" after item 2; host clicks the end of item 2, End, ↓, →, ←, Esc; again ↓ Enter; two suggestions on one line; a chained one | All pass: small ✓ × pill after the text, ↓ focuses ✓, → ×, Esc back, Enter accepts | 1000 passes. **1400 fails** at "↓ from the paragraph's end reaches ✓": here the suggested words wrap to a line of their own and the suite's click lands on the wrap (known); the later "two suggestions" then counts 3 | `2-check-focused-*`, `2-reject-focused-*`, `2-two-*` | judged by eye and keys below |
| Wrapped suggestion, by eye | Peer types a long tail after item 2 so it wraps (1400 and 1000) | Pill stays at the end of the wrapped words, on their line, inside the column; peer's name tag sits over the end of the line above | same | `2-wrap-1400-firefox-*` | passes |
| Wrapped, keys | Host: click in item 2's own last words ("paste, Enter."), then: (a) End, ↓; (b) ↓; (c) → to the end, ↓; (d) click the start of item 2, End, ↓, ↓, ↓; (e) click just left of ✓, ↓; (f) start of item 3, ↑ | (a) ✓; (b) paragraph end, one more ↓ is ✓; (c) ✓; (d) ✓; (e) ✓; (f) ✓ | **(a) fails: End leaves the caret where it was, ↓ then skips ✓ into item 3** (both widths, every run); (b)–(f) as Chromium | `2-wrap-end-down-1400-*` | **fails in Firefox (a)** |
| Wrapped, mouse | × by mouse at its drawn place, then ✓ by keys | works | works | | passes |

### What failed or looked wrong, ranked

1. **Firefox: End then ↓ skips ✓ when the suggestion wraps onto its own
   line.** Can comment. Peer: click the end of item 2, types " plus a
   suggested tail that is long enough to wrap onto the next line here"
   (wraps at 1400 and 1000). Host, Firefox: click in "paste, Enter."
   (item 2's own last words), End, ↓. End does not move the caret (it
   stays 12 characters before the paragraph's end); ↓ goes into item 3;
   ✓ never takes the focus. Chromium: End goes to the paragraph's end,
   ↓ focuses ✓. In Firefox → to the end then ↓, or ↓ ↓, or ↑ from item 3
   do reach ✓. Shots `2-wrap-end-down-1400-{firefox,chromium}-host`.
2. **A suggested link-preview URL (ogp.me) draws as a bare link on the
   host until ✓**; the suggester sees the card. YouTube now draws its
   card while suggested; the preview card does not. Possibly deliberate
   (not fetching a peer's URL before acceptance); if so, a muted
   "preview after accepting" hint would make it read as intended. Shots
   `ogp-suggested-chromium-{host,peer}`, `ogp-accepted-chromium-host`.
3. **A suggested note embed shows only a chip "README.md"**, not the
   embedded note, until ✓ (then the full embed). On the peer, whose vault
   lacks the file, the embed says "README.md (not written yet)", which is
   wrong from the peer's side (the file exists on the host). Shots
   `embed-suggested-chromium-{host,peer}`.
4. The suggested-properties card leaves a gap of about 90 px between
   itself and the title on the host (the card at the top, then empty
   space, then H1). Shot `fm-suggested-chromium-host`.
5. Accepting "URL, Enter" keeps the empty paragraph the Enter made, and
   the Markdown then holds a line with a lone U+00A0 between the URL and
   the next block (both sides agree). Probably the editor's way of
   keeping an empty paragraph, not this stream's. Seen in every pill run's
   final Markdown (`tmp/accept2/*/pill-*.json`).
6. The suggester cannot tell its own pending property from an accepted
   one: the peer draws the suggested `tags` line untinted in the
   properties line (other suggestions are tinted on the peer). Shot
   `fm-suggested-chromium-peer`.
7. A refused fence name (hidden or `../`) tells the host but not the Can
   edit peer, who sees a normal fence and may think a file was made.
   Shot `hostile-settings-chromium-peer`.
8. The math block the suggester just made shows as source while its caret
   stands just after it (KaTeX once it clicks elsewhere). Shot
   `math-block-suggested-chromium-peer`.

Not failures: on the host, suggested words are drawn, not editable
text, so a click on them places no caret (a click just left of ✓ does);
the first pass's 1400 Firefox keyboard failure in
`accept-controls-*-1400` is the known click-at-wrap of that scenario,
and the real behaviour there is item 1 above.

Verdicts: item 5a **nearly clean**: every first-pass failure that broke
the document is fixed in both engines (fences converge in all orders,
the property is visible and accepted by keyboard, rich content draws as
itself except the link preview and the note embed, pills sit right, the
Enter-in-suggestion bug is gone, refused names are told to the host);
the maintainer's exact steps pass. Item 2 **failing in Firefox only, one
key path** (End, ↓ past a wrapped suggestion); clean in Chromium and by
eye in both.

## idb (2026-10-30)

Acceptance pass on `wip/idb` at 3cd37936, dev server on 5186
(`wt-idb-accept-dev`). Firefox on **disk** profiles under `/work`
(`/work/ff-profile-accept-idb-<case>`, a fresh one per case); Chromium in
fresh contexts. Everything driven through the title bar with real keys
and clicks (`>` for the Commands mode, *Settings* for the settings mode,
the file chooser for *Import vault*, the browser's download for *Export
vault*); `window.editor` and `indexedDB.databases()` /
`navigator.storage.getDirectory()` only read. Scripts:
`src/typescript/markdown-editor/tmp/acc/*.mjs` (recipe, neighbours,
wsshare, search probes); scenario
`scenarios/accept-idb.scenario.mjs` (`idb-switch-recipe`, not committed).
Full-size shots: `tmp/shots/accept-idb-*.png`.

### Timings

| | first open | first title-bar search (`sharing`, 40 ms a key) | other |
|---|---|---|---|
| Chromium, no flags (OPFS) | 1.7–1.8 s (4 runs) | row 100 ms after the last key; note open 50–110 ms | export 2.6 MB 1.1–1.3 s; import 325 files 2.8–3.0 s |
| Firefox disk, no flags (IndexedDB), fresh profile | 1.7 s, 2.5 s, 1.7 s (f1, f3, f2) | row 2 ms after the last key (330 ms from the first); note open 53–112 ms | export 1.0–1.2 s; import of the folder-less zip 0.5 s |
| Firefox disk, same profile reopened (IndexedDB) | 1.1 s | row within 1 s of typing | |
| Firefox disk, `?storage=opfs`, fresh profile | 77 s; 134 s (another browser busy) | reopened (1.3 s open): **16.5 s** typed once and left alone; retyping or Escape every 2–10 s: no row in 5 min | |
| Firefox disk, after the recipe (now OPFS) | reload into the empty store 2.9 s | after the import, each note by the search 6–117 s (test.md 117 s) | import 325 files 36.5 s, 45.9 s, a blank page meanwhile |
| Firefox disk, flip to OPFS without the recipe | reload 113.5 s (the demo seeded into the OPFS) | | |

### The table

| case | steps | Chromium | Firefox disk | shots | verdict |
|---|---|---|---|---|---|
| default store | open with no flags; settings mode, `storage`; read IndexedDB/OPFS from the page | OPFS (`opfs: [codeblock]`, no database); *Storage › Backend: Auto* | IndexedDB (`ezco-storage:codeblock`, OPFS empty); *Auto* | recipe-01-open-*, recipe-04-settings-before-firefox | passes (the row says *Auto*, never which store; see 3) |
| first open, first search | timed as above | 1.8 s / 0.1 s | 1.7 s / 2 ms (IndexedDB) | recipe-02-search-* | passes |
| my note | title bar: name, *Create new file*; typed heading, two lines, a typo fixed with Backspace, a list, an edit; double-click a word, selection menu, *Comment*, typed, *Comment* | ok | ok | recipe-05-my-note-* | passes |
| Export vault | `>Export vault`, Enter | `ezco-demo-vault-2026-10-30.zip`, 2.6 MB, said in the title bar | same | recipe-06-exported-chromium | passes |
| Clear vault | `>Clear vault`, Enter: the confirmation; Enter | "Deletes all 325 files of this vault: 316 notes and other files, 3 of them comments, 2 version-log files (every note's history), 7 other hidden files, 40 folders. Nothing brings them back; Export vault first to keep a copy. Enter clears it, Escape keeps it." then "Cleared the vault: 325 files deleted" | same | recipe-07-clear-confirm-*, recipe-08-cleared-firefox | passes |
| switch the setting | settings mode, `storage`, ↓, Enter on *Backend* until it reads the other store | Auto → Opfs (nothing said: Auto is the OPFS here) → Indexeddb: "The next reload opens IndexedDB, which holds a vault of its own: to take this one along, use Export vault and Clear vault now, then reload and use Import vault." | Auto → Opfs: the same sentence for the OPFS | flip-00-switch-said-firefox, flip-00b-switch-said-2-chromium | passes (choices read `Opfs`, `Indexeddb`: known) |
| reload | reload | empty vault in IndexedDB, 2.9 s; field still says `test.md` (no such file) | empty vault in the OPFS, 2.9 s | recipe-10-reloaded-chromium | passes |
| which store after the reload | settings mode, `storage` | **Backend: Auto** while on IndexedDB | **Backend: Auto** while on the OPFS | recipe-11-settings-after-* | **fails** (1) |
| Import vault | `>Import vault`, Enter, the archive in the chooser | "Imported 325 files from export1-….zip" in 2.8 s | 36–46 s of a blank note and an empty dropdown, then the files; the message gone by then | recipe-12-importing-* | passes; Firefox shows no progress (4) |
| identical after | `getText()` and Markdown of my note, test.md, sharing.md, README.md, docs/remaining.md before and after; my comment shown; Export again and every entry compared (sha256) | all equal; comment shown; archives equal but for `.settings/` (the switch's own file, `backend: indexeddb`) and `.vault/state/theo/link-previews.json` (a fetch time) | f3 and the scenario: all equal, comment shown; the same two differences. (f1: the comment was not drawn on one reopen, read within 1 s; not seen again) | recipe-14-my-note-after-chromium, recipe-16-reloaded-again-firefox | passes |
| a reload after | reload once more | IndexedDB, *Backend: Indexeddb*, my note and comment | OPFS, *Backend: Opfs*, my note and comment | recipe-16-reloaded-again-firefox | passes |
| flip without the recipe | a note of mine; switch; reload; settings; set *Auto*; reload; set the first store by name; reload; *Auto*; reload | reload opens a fresh IndexedDB vault seeded with the demo, title bar: "Your vault in the OPFS has 319 files; this is IndexedDB's. To open that one, set storage.backend to opfs and reload; …". Settings there read **Auto**; choosing Auto changes nothing and the reload stays in IndexedDB. *Opfs* by name: back, my note there; the OPFS vault's settings then read **Indexeddb** | the same both ways (OPFS seeded in 113.5 s) | flip-03-reloaded-*, flip-04-settings-*, flip-05-back-reloaded-firefox, flip-07-first-store-again-chromium | message passes; the settings row **fails** (1) |
| Import into a non-empty vault | `>Import vault` on the demo, the archive | the chooser opens; after the pick: "Not imported: This vault is not empty: it holds 318 files (.test.1.js, .test.1.py, .vault/snapshot, …). Clear it first, or import into an empty vault." | same | nonempty-02-refused-* | passes (5, 6) |
| zip from Python, no folder entries | `zipfile` of the 325 files of an export, no directory entries; Clear, Import, open notes, Export, compare | "Imported 325 files from nofolders.zip" 0.7 s; export equal to the original | same, 0.5 s, equal | pyzip-01-imported-* | passes |
| `?storage=` once | `?storage=indexeddb` in Chromium, then no flag | IndexedDB vault (demo), settings *Auto*; next load without the flag: OPFS, with "Your vault in IndexedDB has 318 files; this is the OPFS's …" | `?storage=opfs`: 77 s first open, search as in the timings | force-02-settings-indexeddb-chromium, force-03-no-flag-after-indexeddb-chromium, search-missing-fo-firefox | passes (search: 2) |
| no flags in Chromium | open | OPFS, as before | — | recipe-01-open-chromium | passes |
| `?ws` share on each store | host `?ws` (+ `&storage=`), *Share this note…*, edit; the peer `?join&ws` pastes the link in the title bar; each types | OPFS and IndexedDB: both see each other's words | IndexedDB and OPFS: the same | ws-03-both-typed-* | passes |
| `?peer` on each store | `?peer` (+ `&storage=`), share, paste the link in the pane's title bar, type | OPFS, IndexedDB: synced | IndexedDB, OPFS: synced | peer-01-typed-* | passes |
| scenario `idb-switch-recipe` | the recipe in a fresh context, every step asserted | 1 assertion fails: after the reload *Backend: Auto* | the same one | (tmp/scenarios) | fails on (1) only |

### Failures and oddities, ranked

1. **The settings mode shows the vault's setting, not the store in use.**
   Steps (either browser): open the demo; settings mode, `storage`, ↓,
   Enter until *Backend* reads the other store (Chromium *Indexeddb*,
   Firefox *Opfs*); Escape; reload. The title bar says the other store
   holds 319 files; settings mode, `storage`: **Backend: Auto**, while the
   page is on the store just chosen. Choosing *Auto* there (the obvious
   way back) is no change, says nothing, and the next reload stays in the
   chosen store; only naming the first store (*Opfs* in Chromium) goes
   back, and that vault's settings then read the other store's name
   (*Indexeddb* while on the OPFS). In the recipe the same *Auto* shows
   between the reload and the import (the import puts it right). The
   maintainer's "note which store it opened" cannot be done from the
   settings mode. Shots: recipe-11-settings-after-*, flip-04-settings-*,
   flip-07-first-store-again-chromium.
2. **Firefox on the OPFS: the title-bar search shows nothing until its
   index is read, and starting again restarts that.** Steps: Firefox,
   disk profile, `?storage=opfs` (or after the recipe); once open, click
   the title bar, Ctrl+A, type `sharing`: no dropdown at all (no row, no
   "Create new file", no "searching"); Enter does nothing. Left alone,
   the rows come after 16.5 s; retyped or Escaped every 2–10 s, none in
   5 minutes. After the recipe's import, the notes took 6–117 s each to
   be found. Not the default store (IndexedDB answers in 2 ms), but a
   person who chose the OPFS sees a dead field. Shots:
   search-missing-fo-firefox, search-once-fo-firefox (and
   typeprobe-01-typed-f2-firefox for IndexedDB).
3. Nothing says which store is open (the row reads *Auto*; the open
   message names the other store only when it has files).
4. Firefox, Import vault into the OPFS: 36–46 s of an empty note and an
   empty dropdown, no progress, the "Imported …" line gone by the time it
   ends; the field meanwhile names `test.md`, which the empty vault does
   not hold (also after Clear and the reload, both browsers; console
   `ENOENT test.md`). Shot: recipe-12-importing-firefox.
5. Import into a non-empty vault opens the file chooser first and
   refuses after the pick; the refusal's examples are hidden files
   (`.test.1.js, .test.1.py, .vault/snapshot`), not notes. Shot:
   nonempty-02-refused-*.
6. After a switch the message replaces the settings list; a second Enter
   (meant for the row) does nothing and the sentence stays (Firefox:
   still "opens the OPFS"). Shot: flip-00b-switch-said-2-chromium.
7. Seen once, not reproduced: in the first Firefox recipe run's checks
   after the import (OPFS, the search answering after up to 117 s, my
   script retyping names), `sharing.md` gained a line
   `# [README.md](http://README.md)` (in the second export, not the
   first): keys meant for the title bar reached a note that opened late.
   Steps to try: on the OPFS, type a name, Enter when the row comes, and
   type the next name while the note is still opening.

Verdict: the IndexedDB backend, the Firefox default, the recipe and the
identity after it pass in both browsers (Firefox on disk: first open
1.7 s, first search 2 ms); the settings mode's *Backend* row misreports
the store after any switch (1), and the OPFS path in Firefox leaves the
title-bar search dead for 16 s or more (2).

## Final pass (2026-10-31, tip f267d258)

Fresh Opus subagent, worktree `/work/wt/final` (`wip/final`), dev server
`wt-final-dev` on 5190, every run under a systemd unit with the wrapper
browsers. Two contexts per live case over the dev server's `?ws` relay
(host `?ws`, peer `?join&ws`, or `?ws` for a peer with a vault of its
own), real keys, clicks and pastes, every wait on the test surface.
Every reproduction is a case in its stream's matrix (prefix `final-`, or
rows `final-*` in the live-components table); the ones that fail on the
editor are marked `open:` so the suite stays green and says so.

### The whole suite

`pnpm scenarios --browser both` (unit `wt-final-suite`, 2 workers per
engine): **365/370 passed in 18 min 54 s wall** (30 min 54 s CPU, 74 min
56 s summed); 4 slow timing proofs not run (`--slow`). Failures, each
rerun alone three times per browser (`--workers 1`):

| case | in the suite | alone (3 × 2) | verdict |
|---|---|---|---|
| `accept-c-suggest-link-preview-ogp` | both browsers: the suggested ogp.me card not drawn within 5 s on either side | run 1 failed in both (19 s), runs 2-3 passed (7 s) | intermittent 4/6 alone: the first, cold fetch of ogp.me by the dev server's preview fetcher outlasts the case's 5 s window; cached after |
| `accept-wrap-probe-1400` | Chromium: one key path missed ✓ | 6/6 pass | intermittent (load) |
| `join-settles` (Firefox) | browser went away at 04:39:38 | 6/6 pass | harness: both Firefox workers disconnected at the same second (`events.log`), when the lead's process was restarted |
| `fence-outside-share` (Firefox) | same disconnect | 6/6 pass | harness, as above |

Ten slowest: firefox `acc3-caret-commenter-p2-item2` 54.7 s,
`-item1` 48.6 s, `-item2-settled` 42.8 s; chromium
`acc3-caret-commenter-p2-item2` 39.2 s; `accept-chrome-settings-file-rounds`
38.8 s (Chromium) and 38.7 s (Firefox); chromium
`acc3-caret-commenter-p2-item1` 37.8 s, `-item2-settled` 33.5 s;
chromium `acc2-a-5b-edit` 26.6 s; firefox `idb-switch-recipe` 24.9 s.

The new cases (`--grep final`, 26 per browser): 38/38 pass and 14/14
open fail as recorded below, the same in both browsers, in each of three
runs (the reproducible ones rerun three times alone: `final-task-ticked-edit`
6/6, `final-two-shares-*` every run).

### The items

Item 6's headers: the dev server sends no `Cross-Origin-Embedder-Policy`
or `Cross-Origin-Opener-Policy` (`curl -I` on `/` and `/?ws`), so nothing
in the demo's own config blocks Firefox's players; the embed cases pass
in Firefox.

| item | what I did | Chromium | Firefox | cases | shots | verdict |
|---|---|---|---|---|---|---|
| 1 join, live by default | suite's `join-settles`, `share-join`, `acc2-b-1-*`; new: paste the same link again while joined, type, reload the peer (`?join`); a peer with a vault of its own (`?ws`) joins, then reloads | join settles, field names the note, no "Joining…", live and carets both ways at once; the second paste changes nothing (one person, one caret each way, words once). Reload of a `?join` page: empty, field blank, not live. Peer with its own vault: the joined note is written over its own `sharing.md`; after a reload no share, not live | same | `join-settles`, `final-join-again-then-reload` (open), `final-join-own-vault-then-reload` (open) | m3-final-1-join-{host,peer}-{chromium,firefox}, m3-final-1-own-vault-reloaded-peer-chromium | passes as the item says; fails on the neighbours (3, 4 below) |
| 2 suggestion controls | suite's `accept-controls-*`, `accept-pill-*`, `accept-controls-wrap-*` (✓ and × by mouse and by keys, light/dark, 1400/1000); new: a suggested deletion rejected then accepted, a suggestion undone and redone by the peer | small ✓ × beside the suggestion, reachable by keys; deletion shown struck with ✓ ×, × restores on both sides, ✓ removes on both; Ctrl+Z on the peer takes the suggestion off the host, Ctrl+Shift+Z puts it back | same | `final-item-deleted-suggested`, `final-suggestion-undone` | m3-final-2-controls-light-chromium, m3-final-2-controls-dark-firefox | passes |
| 3 preview, target edited | suite's `preview-target-edited` (the exact sequence), `preview-hidden-offered-back`; new: `/` → `/#top` → `http://` → `HTTPS://OGP.ME`, then undo | the card follows every edit, no second card offered, never vanishes; "Show in note" offered while editing a hidden one; undo brings back `https://ogp.me/` with its card. 1 of 6 Chromium runs: the popover did not close within 3 s after Enter | same | `preview-target-edited`, `preview-hidden-offered-back`, `final-preview-equivalent-forms` | m3-final-3-target-editing-firefox, m3-final-3-equivalent-applied-chromium | passes (popover close: intermittent 1/6 in Chromium) |
| 4 auto-embed removal | suite's `embed-removed`; new: on a live share, the host's × on a YouTube player, the peer puts it back from its popover | × writes `[url]{.nopreview}`, the link stays, the player stays away after reopening; on a share the peer's player goes too and comes back on both sides from the peer's popover | same | `embed-removed`, `final-embed-removed-live` | m3-final-4-removed-live-{host,peer}-firefox | passes |
| 5a every component, both sides | suite's table (`accept-c-suggest-*`, `accept-c-live-*`, lists at depth 1-2 of every kind, quotes, callouts, folds, fences, tables, math, front matter, links, previews, embeds, footnotes, marks), `components-*`, file suggestions and conflicts; new rows: bullets at depth 3, a checked task, a level-3 heading, a table's second cell by Tab; new cases: a task the host wrote ticked by the peer (Can edit, Can comment) | every row passes suggested (✓ then ×) and live (both ways). The peer's (Can edit) **first click on the host's task box ticks nothing** on either side; a second click ticks it on both. A commenter's click changes nothing and says nothing | same | `accept-c-*-final-*`, `final-task-ticked-edit` (open), `final-task-ticked-comment` | m3-final-5a-items-host-firefox, m3-final-5a-file-host-chromium, m3-final-5a-task-first-click-peer-firefox | passes but for the first click (2 below) |
| 5b grant boundary | suite's `grant-boundary`, `acc2-a-5b-*`, `acc3-*`, `accept-neighbours-*` (all pass); new: the host shares a **second** note (test.md) with peer B while peer A holds sharing.md, both type, the host comes back | nothing of test.md or peer B reaches peer A (screen and wire), nothing of sharing.md reaches peer B. But once the second link is made **peer A loses the host** (people `[]`, "waiting for a peer"), and back in sharing.md the host says "away from the live note", is not live, and its words never reach peer A | same | `grant-boundary`, `final-two-shares-{comment,edit}` (open) | m3-final-5b-settings-peer-firefox, m3-final-5b-two-shares-host-back-firefox, m3-final-5b-two-shares-peerA-firefox | boundary holds; fails: one live share at a time (1 below) |
| 6 caret and embed | suite's `caret-and-embed` (↑↓←→ land on the player, Backspace/Delete remove it, explicit form too); new: ↓ onto the player, Ctrl+X, Ctrl+End, Enter, Ctrl+V | arrows and Backspace/Delete as asked; **Ctrl+X on the reached player removes nothing** (the focus is on the card, the editor's selection a caret in the URL line); Ctrl+V then pastes the URL a second time (Chromium; Firefox pastes nothing) | same | `caret-and-embed`, `final-caret-embed-cut-paste` (open) | m3-final-6-down-on-player-firefox, m3-final-6-cut-nothing-chromium | passes as asked; cut/copy of an embed fails (5 below) |
| 7 menu label class | suite's `menu-label` (block, selection, callout, share dialog, presence, save menus); new: a heading's, a list item's, a quote's and a table's menu, every stylesheet rule, the whole page | no `-item-label` element in any menu or anywhere in the page, no CSS rule names it, each row's label is its own text | same | `menu-label`, `final-menus-without-label` | m3-final-7-block-menu-firefox, m3-final-7-share-dialog-chromium | passes |
| 8 Commands | suite's `commands-actions`, `accept-chrome-commands-are-actions`; new: `>` mode with `embed`, `table`, `code`, `divider`, `front`; `/share`, `/save`, `/settings`, `/live` in the note | Commands list actions only; `/` offers insertions only, `/head` offers Heading 1 | same | `commands-actions`, `final-commands-and-slash-apart` | m3-final-8-commands-firefox, m3-final-8-slash-chromium | passes |
| 9 save as you type, dirty dot | suite's `settings-file-autosave`, `settings-file-race`, `accept-chrome-*` rounds; new: `autosave: false` typed by hand in the device file and saved, then `true`; the host's dot while the peer types, autosave on and off | the file's own text sets the switch and it holds in sharing.md; unsaved until ⌘S with it off, written as typed with it on; on a share the host's dot says unsaved for the peer's words with autosave off (⌘S writes them) and saved with it on | same | `settings-file-autosave`, `final-autosave-by-the-file-text`, `final-dot-while-the-peer-types-{on,off}` | m3-final-9-settings-unsaved-firefox | passes |
| 10 presence indicator | suite's `indicators-place`, `accept-chrome-indicators-two-browsers`; new: both sides dark at 1000 and 720 px | presence and save dot right of the field, inside the title bar, clear of the field and the theme switch, no overflow, the field ≥ 160 px | same | `indicators-place`, `final-indicators-narrow-dark` | m3-final-10-indicators-chromium, m3-final-10-narrow-dark-peer-firefox | passes |
| 11 storage switch recipe | suite's `idb-switch-recipe` and `storage-switch-recipe` (pass, both browsers); new: the recipe on a vault with a share (a peer joined and typed), a line in the device settings file | settings line and the peer's words back after the import, vault in the other store. With the share open, **Clear vault clears but says nothing** and the field still names the deleted `sharing.md`; after the recipe the share is gone (`share: null`) and the old link opens nothing for a new peer (30 s) | same | `idb-switch-recipe`, `storage-switch-recipe`, `final-switch-recipe-share-and-settings` (open) | m3-final-11-clear-with-share-firefox | recipe passes; fails with a share (4, 6 below) |

### What failed or looked wrong, ranked

1. **A second share drops the first share's peer** (5b, 1). Both
   browsers, every run. Host `?ws`: *Share this note…* Can comment or Can
   edit on sharing.md; peer A (`?join&ws`) pastes the link, joins, live.
   Host opens test.md by the title bar: peer A sees the host away (as it
   should). Host *Share this note…* on test.md: peer A's people become
   `[]`, its status "waiting for a peer · live". Peer B joins test.md;
   host and peer B edit together fine. Host opens sharing.md again: its
   status "synced with 1 peer · away from the live note", not live, no
   caret either way, the host's typed words never reach peer A. Nothing
   leaks across (wire and screen checked). Case `final-two-shares-edit`,
   `-comment`; shots m3-final-5b-two-shares-host-back-firefox,
   m3-final-5b-two-shares-peerA-firefox. Looks like one live session per
   vault, replaced by the newest share.
2. **The peer's first click on a task box after joining ticks nothing**
   (5a). Host writes `- [ ] Final task …` after the list, shares Can edit;
   peer joins, clicks the box: unticked on both sides; a second click
   ticks it on both. 6/6 alone, both browsers. The host's own click ticks
   at once. Likely the known "first click after the join is lost"
   (SESSION.md), reaching checkboxes too. Case `final-task-ticked-edit`;
   shot m3-final-5a-task-first-click-peer-firefox.
3. **Joining writes over the peer's own same-named note** (1, 5a's
   "a file which already exists within the vault"). Peer on `?ws` (the
   demo's vault, which has its own `sharing.md`) pastes the host's link:
   once joined, the peer's own `sharing.md` file holds the host's text,
   with no question asked. (Both start from the same seed here; with a
   real vault of one's own this is silent loss.) Case
   `final-join-own-vault-then-reload`.
4. **A joined share does not survive the peer's reload.** `?join` page:
   reload, the page is empty, field blank, not live. `?ws` page: reload,
   `share: null`, not live, the host shows no peer. The host's share is
   reopened from its store; the joiner's is not, and nothing says so.
   Cases `final-join-again-then-reload`, `final-join-own-vault-then-reload`;
   shot m3-final-1-own-vault-reloaded-peer-chromium. (The runner rewrites
   the demo's seeds on each load, so the `?ws` peer's note after reload is
   the seed: the text check there is not evidence; `share: null` is.)
5. **Cut and copy of an embed reached by the arrows** (6). embeds.md, end
   of "Nothing is asked of the provider…", ↓ ↓ (the player shows selected,
   the focus on `.ezco-mde-player-card`), Ctrl+X: the line stays. Ctrl+End,
   Enter, Ctrl+V: Chromium pastes the URL again (two copies), Firefox
   nothing. Backspace and Delete work. Case `final-caret-embed-cut-paste`;
   shot m3-final-6-cut-nothing-chromium.
6. **Clear vault with a share open** (11). After sharing and a peer's
   visit, `>Clear vault`, Enter, Enter: the vault is cleared but "Cleared
   the vault" is never said, the field still names `sharing.md` and the
   presence ring stays; after Export → Clear → switch → reload → Import
   the share is gone and the old link opens nothing (30 s). Whether a
   share should survive the recipe is the maintainer's call; the README's
   recipe does not say it will not. Case
   `final-switch-recipe-share-and-settings`; shot
   m3-final-11-clear-with-share-firefox.
7. Intermittent: `accept-c-suggest-link-preview-ogp` fails on a cold
   preview fetch (2 of 6 alone, the first run in each browser);
   `accept-wrap-probe-1400` once in the suite (0/6 alone);
   `final-preview-equivalent-forms` once in Chromium (the popover not
   closed within 3 s after Enter; 0/6 since).
8. Looked: at 720 px the document outline keeps its column and the title
   wraps to two lines (m3-final-10-narrow-dark-peer-firefox); the
   indicators themselves are fine.

## Final re-pass (2026-10-31, tip dae61cc5)

Fresh Opus subagent, worktree `/work/wt/final2` (`wip/final2`), dev
server `wt-final2-dev` on 5193, every run under a systemd unit with the
wrapper browsers. Two contexts per live case over the dev server's `?ws`
relay, real keys, clicks and pastes, every wait on the test surface. New
cases are prefixed `final2-`, added to the existing matrices
(`live.scenario.mjs`, `links.scenario.mjs`, `accept-live-components`,
`accept-idb`); the ones failing on the editor are marked `open:`.

### The whole suite

`pnpm scenarios --browser both` (unit `wt-final2-suite`, 2 workers per
engine, started once `gate-final-fixes` had ended): **471/482 passed in
20 min 5 s wall** (36 min 42 s CPU, 78 min 56 s summed), 4 open ones
failing as recorded (`final-two-shares-{edit,comment}`, both browsers), 4
slow timing proofs not run. The run already held my first `final2-` cases
(34); without them: **447/448** of the existing cases passed.

| case | in the suite | alone (3 × 2) | verdict |
|---|---|---|---|
| `accept-focus-empty-fence-reload` (Firefox) | the typed fence's field did not take the focus within 3 s; the empty fence not in the note after the reload | 6/6 pass | intermittent (load), 1 in the suite |
| `final2-first-click-{player-remove,title-bar,wikilink-ungranted}` | failed, both browsers | see the ranked list | findings, marked `open` since |
| `final2-{joiner,host}-export-import*` | my case's harness error (Import into a vault with files is refused before any file chooser; the case waited for one) | fixed in the case, 8/8 since | not the editor |

Ten slowest: `final-two-shares-comment` 41.2 s (Firefox) and 40.9 s
(Chromium), `final2-joiner-export-import` 40.8 s (Chromium, the harness
error above), `final-two-shares-edit` 40.4 s and 40.0 s,
`final2-joiner-export-import` 39.8 s (Firefox), `final2-host-export-import-with-peer`
39.1 s and 38.2 s, `accept-chrome-settings-file-rounds` 37.4 s (Firefox)
and 36.8 s (Chromium).

The `final2-` set (19 cases × 2 browsers) then ran three more times
(`--grep final2-`, the first with `--acceptance`): 32/32 non-open pass in
each run; the 6 open ones fail in runs 2 and 3; in the acceptance run
(slower, a shot per step) `player-remove` passed in both browsers and
`title-bar` in Chromium.

Item 6's headers: `curl -I` on `/` and `/?ws` shows no
`Cross-Origin-Embedder-Policy` or `-Opener-Policy`; the embed cases pass
in Firefox.

### The items

Each item's existing cases rerun with `--acceptance` in both browsers
(all pass but the open `final-two-shares-*`), plus the new neighbours.

| item | what I did | Chromium | Firefox | cases | shots | verdict |
|---|---|---|---|---|---|---|
| 1 join, live by default | suite's `join-settles`, `share-join`, `final-join-*`; new: the whole join and a rejoin by reload with the editor's own windows (`timing: 'real'`); Leave share → reload → paste the link again → type both ways → reload again; Stop editing live → reload → *Edit live* → reload | settles, no "Joining…", live both sides, one caret each way at once, both with real timing and after every rejoin; Stop editing live holds across the reload, *Edit live* brings it back and the reload keeps that; after the second reload of the leave/rejoin case the words typed vanished from both sides once (1 of 14 runs) | same; the vanishing not seen (0/5) | `join-settles`, `final2-join-and-rejoin-real-timing`, `final2-leave-reload-rejoin-type`, `final2-stop-live-reload-start-again` | m3-final2-1-join-{host,peer}-firefox, m3-final2-1-real-timing-rejoined-peer-chromium, m3-final2-1-leave-rejoin-peer-firefox, m3-final2-1-live-again-peer-chromium | passes; intermittent 1/14 (Chromium): words typed just after a rejoin lost (4 below) |
| 2 suggestion controls | suite's `accept-controls-*` (light/dark, 1400/1000, ✓ × by mouse and keys), `final-item-deleted-suggested`, `final-suggestion-undone` | ✓ × beside the suggestion, by keys; accepted on both sides | same | `accept-controls-*` | m3-final2-2-controls-light-chromium, m3-final2-2-controls-dark-firefox | passes |
| 3 preview, target edited | suite's `preview-target-edited` (the exact sequence), `preview-hidden-offered-back`, `final-preview-equivalent-forms` | the card follows, never vanishes; "Show in note" offered while editing | same | as named | m3-final2-3-editing-firefox | passes |
| 4 auto-embed removal | suite's `embed-removed`, `final-embed-removed-live` | × writes `{.nopreview}`, link stays, back from the popover, on both sides of a share | same | as named | m3-final2-4-removed-firefox | passes |
| 5a every component, first clicks | suite's component table (`accept-c-*`, all pass) and `final-first-click-*`, `critic-first-click-*`; new: the joiner's first click, while its input is held, on a player's ×, a table cell (then typing), a wikilink, the title bar's field (then typing), the live status; the first tick of a task after a rejoin by reload | table cell, live status, task after rejoin: work at once. **Player ×: the first click removes nothing** (the second does). **Title bar: keys typed go into the shared note's heading**, on both sides | same | `final2-first-click-*` (3 open) | m3-final2-5a-player-x-first-click-peer-chromium, m3-final2-5a-title-bar-keys-in-heading-host-firefox | fails on two controls (2, 3 below) |
| 5b grant boundary | suite's `grant-boundary`, `acc2-a-5b-*`, `acc3-*`, `accept-neighbours-*`; `final-two-shares-*` (open); new: the joiner clicks a wikilink to README.md (not granted), types there | nothing of README reaches the peer, nothing it types there reaches the host's README or note; but the peer is taken to an **empty, editable "README.md"**, off the shared note, nothing said. Two shares: still drops the first share's peer | same | `grant-boundary`, `final-two-shares-*` (open), `final2-first-click-wikilink-ungranted` (open) | m3-final2-5b-host-embed-elsewhere-peer-firefox, m3-final2-5b-two-shares-peerA-host-back-firefox, m3-final2-5b-wikilink-readme-peer-chromium | boundary holds; fails: two shares (1), wikilink (5) |
| 6 caret and embed | suite's `caret-and-embed`, `final-caret-embed-*`, `critic-caret-embed-*`; new: cut → Ctrl+Z → Ctrl+Shift+Z → Ctrl+Z; a preview card (test.md's ogp.me) cut and pasted; an embed copied into another note; cut on a live share by the host and by the peer, pasted after the heading | each step once, as expected; the other side follows (line and player gone, back once at the new place, same Markdown both sides) | same | `final2-embed-cut-undo-redo`, `final2-card-cut-paste`, `final2-embed-copy-other-note`, `final2-embed-cut-live-{host,peer}` | m3-final2-6-cut-pasted-firefox, m3-final2-6-cut-live-host-firefox | passes |
| 7 menu label class | suite's `menu-label`, `final-menus-without-label` | no `-item-label` anywhere | same | as named | m3-final2-7-block-menu-firefox | passes |
| 8 Commands | suite's `commands-actions`, `final-commands-and-slash-apart` | actions only; `/` insertions only | same | as named | m3-final2-8-commands-chromium | passes |
| 9 save as you type, dot | suite's `settings-file-autosave`, `-race`, `accept-chrome-*`, `final-autosave-by-the-file-text`, `final-dot-while-the-peer-types-*` | the toggle holds; unsaved until ⌘S | same | as named | m3-final2-9-unsaved-firefox | passes |
| 10 presence indicator | suite's `indicators-place`, `final-indicators-narrow-dark` | outside the field, in the title bar | same | as named | m3-final2-10-indicators-chromium | passes |
| 11 storage switch / vault commands | suite's `idb-switch-recipe`, `storage-switch-recipe`, `final-switch-recipe-share-and-settings`, `critic-*-clears-*`, `final-leave-share-*`; new: a joiner (own vault) exports (its own files, not the share's copy), imports (refused: "this vault holds 314 files", its own count; still live); a host with a peer joined exports (the peer's words in it) and imports (refused, the share live, the peer gets the host's next words); a joiner does the whole recipe (Clear leaves the share, import back, the link joins again, live); a `?join` page's Clear vault ("The vault is empty already", the share kept) | as said | same | `final2-joiner-export-import`, `final2-host-export-import-with-peer`, `final2-joiner-switch-recipe`, `final2-join-page-clears-vault` | m3-final2-11-joiner-recipe-rejoined-peer-chromium, m3-final2-11-recipe-share-after-firefox | passes |

### What failed or looked wrong, ranked

1. **A second share drops the first share's peer** (5b). Unchanged, the
   recorded design change: `final-two-shares-{edit,comment}` fail in
   every run, both browsers. Shot m3-final2-5b-two-shares-peerA-host-back-firefox.
2. **Keys typed in the title bar right after a join go into the shared
   note** (5a, the first click). Host shares sharing.md (Can edit); the
   peer pastes the link, Enter; as soon as the note shows, the peer
   clicks the title bar's field, Ctrl+A, types `q` and four letters: the
   field keeps "sharing.md", the first letters land at the start of the
   heading ("qSharing a note, live") on the peer **and the host**; a
   second try, once the join is over, works. Fails 10 of 11 runs (passed
   once in Chromium with the acceptance run's slower pace). SESSION.md's
   critic note says the guard drops chrome keys only once the session is
   ready; before ready they still reach the note. Case
   `final2-first-click-title-bar` (open); shot
   m3-final2-5a-title-bar-keys-in-heading-host-firefox.
3. **A joiner's first click on a player's × removes nothing** (5a, the
   first click). Host types a YouTube URL on its own line after the list,
   shares (Can edit); the peer joins; as soon as the player shows, hover,
   click its ×: the × takes the focus, the player and the line stay,
   no `{.nopreview}` on either side; a second click works. Fails 9 of 11
   runs, both browsers (passed in the acceptance run). Likely the held
   press's synthetic replay (SESSION.md: "a control acting on `isTrusted`
   would not act"). Case `final2-first-click-player-remove` (open); shot
   m3-final2-5a-player-x-first-click-peer-chromium.
4. **Words typed right after a rejoin vanished, once** (1). In
   `final2-leave-reload-rejoin-type`, after the peer's second reload
   (rejoined by itself), the peer typed a sentence: the host showed it,
   then after both settled neither side had it (nor the host's sentence
   typed after). 1 of 14 runs (Chromium, under the lead's gate load); not
   seen again in 13. Recorded as intermittent, no shot (the step's shots
   are taken only with `--acceptance`).
5. **A wikilink to a note not granted opens an empty note** (5b,
   looked wrong). Host writes `[[README` → README.md in sharing.md,
   shares; the peer clicks the link: its field says README.md, the note
   is empty and editable, the shared note gone from view, nothing says
   README is not shared. Nothing leaks (what the peer types there reaches
   neither the host's README nor its note), but a person reads "README is
   empty". Every run, both browsers. Case `final2-first-click-wikilink-ungranted`
   (open); shot m3-final2-5b-wikilink-readme-peer-chromium.
6. Intermittent: `accept-focus-empty-fence-reload` (Firefox) once in the
   suite, 0/6 alone.
7. Looked: on a `?join` page, Clear vault says "The vault is empty
   already" and keeps the share; consistent with "the commands act on
   the person's own vault", though the README's "Clear vault first
   leaves the share" reads as if it always does. Not tried: a Chromium
   host with a Firefox peer (the maintainer's setup): the runner runs one
   engine per scenario.

## Final verification (2026-10-31, tip 10da65e5)

The same subagent as the re-pass, on the fix round's tip: worktree
`/work/wt/final3` (`wip/final3`), dev server `wt-final3-dev` on 5194,
every run under a systemd unit with the wrapper browsers, the same rules
(real input, waits on the test surface only). New cases are prefixed
`final3-`, added to `accept-live-components.scenario.mjs`.

### The whole suite

`pnpm scenarios --browser both` (unit `wt-final3-suite`, 2 workers per
engine, started once `gate-final-fixes2` had ended): **502/508 passed in
23 min 36 s wall** (39 min 3 s CPU, 92 min 29 s summed). 6 open cases
failed as recorded: `final-two-shares-{edit,comment}` and the new
`final3-first-click-while-host-types`, each in both browsers. 4 slow
timing proofs were not run.

| case | in the suite | alone (3 × 2) | verdict |
|---|---|---|---|
| `accept-c-suggest-link-preview-ogp` | both browsers: the suggested ogp.me card not drawn within 5 s | 4/6 (run 2 failed in both) | intermittent: the dev server's cold `/__preview` fetch (SESSION.md, `warmPreview`) |
| `accept-wrap-one-own-end-down-1000` (Firefox) | failed | 6/6 | intermittent (load) |
| `accept-wrap-probe-1400` (Chromium) | failed | 6/6 | intermittent (load) |
| `accept-file-exists-src_App_tsx-keep` (Chromium) | failed | 6/6 | intermittent (load) |
| `accept-file-exists-README_md-keep` (Chromium) | failed | 6/6 | intermittent (load) |

Ten slowest: `final-two-shares-comment` 48.4 s (Firefox) and 46.9 s
(Chromium), `final-two-shares-edit` 46.7 s and 44.8 s,
`acc3-caret-commenter-p2-item2-settled` 39.8 s and `-item2` 39.3 s
(Firefox), `accept-chrome-settings-file-rounds` 38.4 s and 38.1 s,
`acc3-caret-commenter-p2-item2-settled` 30.3 s (Chromium),
`accept-c-suggest-link-preview-ogp` 28.8 s (Chromium).

Repeated runs (both browsers, the first of each with `--acceptance`):

- `final2-`: 42/42 in each of three runs. This includes the fix round's
  `final2-first-click-preview-hide` and `final2-ungranted-by-title-bar`;
  the three cases that were `open` before now pass every time.
- `final-first-click`: 8/8 in each of three runs.
- `final3-`: 18/18 non-open in each of three runs. The open
  `while-host-types` failed in all three runs, in both browsers.

### The items

Items 1, 3, 4, 6, 7, 8, 9, 10 and 11: their cases all pass in the suite in
both browsers (as listed in the re-pass's table); verdicts unchanged.
What this verification tried is on items 2, 5a and 5b:

| item | what I did | Chromium | Firefox | cases | shots | verdict |
|---|---|---|---|---|---|---|
| 2 suggestion controls, first press | a commenter suggests; (a) the host reloads and presses ✓ or × as soon as the control is back; (b) the host shares the note a second time, Can edit, and a third person (the editor) joins and presses ✓ at once, during its join's hold | (a) ✓ and × act at once on both sides (the host's input was not held after its reload, so this does not exercise the held press); (b) the editor is offered ✓, its first press accepts on all three sides; the commenter keeps the host and the editor as people (a second share of the *same* note does not drop the first) | same | `final3-first-click-suggestion-{accept,reject}-after-host-reload`, `final3-first-click-suggestion-editor-third` | m3-final3-2-accept-after-reload-host-firefox, m3-final3-2-editor-third-pressed-chromium | passes |
| 5a first clicks | the re-pass's `final2-first-click-*` (player ×, preview ×, table cell, title bar, live status, task after a rejoin) and `final-first-click-*`; new: the title bar's field pressed, Ctrl+A and keys at the very first frame the joined note shows; the same keys with no click (the field still focused from the paste); the host's task ticked by the joiner's first click at the first frame, with the host quiet and with the host typing live | player ×, preview ×, title bar (clicked at the first frame: every key in the field, none in the note on either side) all act on the first press. With no click, the keys go into the shared note's heading on both sides, whole (the fix round records this case). **While the host types, the first click on the task ticks nothing on either side**; a second click ticks it; with the host quiet the same first-frame click ticks at once | same | `final2-first-click-*`, `final3-title-bar-first-frame-{click,no-click}`, `final3-first-click-first-frame-task`, `final3-first-click-while-host-types` (open) | m3-final3-5a-title-bar-first-frame-peer-chromium, m3-final3-5a-title-bar-no-click-keys-in-note-host-firefox, m3-final3-5a-player-x-first-click-host-chromium, m3-final3-5a-preview-x-first-click-peer-firefox | fails: the first click while the host types (1 below) |
| 5b notes the share does not hold | `final2-first-click-wikilink-ungranted`, `final2-ungranted-by-title-bar`; new: "Create new file" README.md in the joiner's search, then typing there; a fence naming example.ts typed by the joiner; `[[Brand new …]]` typed and clicked by the joiner | the wikilink and a new name are refused ("Not opened: README.md is not shared with you", "… Brand new ….md is not shared with you"), the joiner stays on its note; Create new file makes a README.md in the share, and what is typed there reaches neither the host's README.md nor its note; the fence reads nothing of example.ts on the joiner; no file of the new name in the host's vault | same | `final3-ungranted-create-existing-name`, `final3-ungranted-fence`, `final3-new-name-wikilink` | m3-final3-5b-wikilink-refused-peer-firefox, m3-final3-5b-new-name-refused-peer-chromium, m3-final3-5b-create-readme-in-share-peer-chromium, m3-final3-5b-fence-unshared-peer-firefox | passes (two shares of different notes: still open) |
| 11 Clear vault on `?join` | `final2-join-page-clears-vault` | "The vault is empty already; the share stays open (Leave share closes it)", the share kept | same | as named | – | passes |

### What failed or looked wrong, ranked

1. **The first click while the host types live ticks nothing.** Host
   writes `- [ ] Final task …` after the list, shares (Can edit), clicks
   the end of the heading; the peer pastes the link and presses Enter
   while the host types a sentence key by key; as soon as the task shows
   on the peer (its input held), the peer clicks the box. After both
   settle the task is unticked on both sides; a second click ticks it. The
   host's sentence arrives whole, once. Fails every run, 15 of 15
   (2 in the suite, 6 in the repeats, 7 while writing the case), both
   browsers. The same click with the host quiet
   (`final3-first-click-first-frame-task`) ticks at once, every run. Case
   `final3-first-click-while-host-types` (open).
2. **A second share of a different note drops the first share's peer**
   (5b). Unchanged, `final-two-shares-*` open.
3. Looked: keys typed straight after pressing Enter on the share link
   (no click, the field still focused from the paste) go into the shared
   note's heading on both sides (`final3-title-bar-first-frame-no-click`,
   shot m3-final3-5a-title-bar-no-click-keys-in-note-host-firefox). The
   fix round records this as kept. A person who goes on typing in the
   field they just pasted into would not expect it.
4. Looked: "Create new file" README.md on a joiner makes a note of that
   name in the share, so the share now holds a README.md that is not the
   host's file. Nothing is overwritten and nothing reaches the host's
   vault, but a person is not told that the host has a README.md of its
   own (5a's "a file which already exists within the vault, but not from
   their perspective").
5. Intermittent: `accept-c-suggest-link-preview-ogp` (cold preview fetch,
   2 of 6 alone), four layout or file cases once each in the suite (0/6
   alone).

## Final verification 2 (2026-10-31, tip 01b00ecb)

The same subagent, on round 4's tip: worktree `/work/wt/final4`
(`wip/final4`), dev server `wt-final4-dev` on 5196, every run under a
systemd unit with the wrapper browsers, the same rules. New cases are
prefixed `final4-`, added to `accept-live-components.scenario.mjs`.

### The whole suite

`pnpm scenarios --browser both` (unit `wt-final4-suite`, started once
`gate-final2` had ended): **541/544 passed in 24 min 38 s wall** (40 min
51 s CPU, 96 min 14 s summed). 6 open cases failed as recorded:
`final-two-shares-{edit,comment}` and the new
`final4-first-click-same-block-while-host-types` (round 4's recorded
limit, below), each in both browsers. 4 slow timing proofs were not run.

| case | in the suite | alone (3 × 2) | verdict |
|---|---|---|---|
| `accept-settings-sides-edit` (Chromium) | the host did not see the peer away within 5 s | 6/6 | intermittent (load) |
| `accept-c-live-bullet-d2` (Chromium) | the peer's Markdown lacked the host's nested bullet at the check | 6/6 | intermittent (load) |
| `accept-wrap-probe-1000` (Chromium) | one key path missed ✓ | 6/6 | intermittent (load), as in earlier passes |

Ten slowest: the four `final-two-shares-*` runs (45.7–46.7 s),
`acc3-caret-commenter-p2-item1` 41.8 s, `-item2` 38.8 s and
`-item2-settled` 38.7 s (Firefox), `-item2` 38.4 s (Chromium),
`accept-chrome-settings-file-rounds` 38.2 s (Firefox) and 37.7 s
(Chromium).

Repeated runs (both browsers, the first of each with `--acceptance`):

- `final4-`: 18/18 non-open in each of three runs; the open `same-block`
  case failed in every run.
- `final3-`: 20/20 in each of three runs. This includes
  `final3-first-click-while-host-types`, open before and passing every
  time now, and the stricter `-no-click`.
- `final2-`: 42/42 in each of three runs.
- `final-first-click`: 8/8 in each of three runs.

### The items

Items 2, 3, 4, 5b (but the open two shares), 6, 7, 8, 9, 10 and 11: their
cases all pass in the suite in both browsers; verdicts unchanged. What
this verification tried is on items 1 and 5a:

| item | what I did | Chromium | Firefox | cases | shots | verdict |
|---|---|---|---|---|---|---|
| 5a first click while the host types | the host's task after the list, shared Can edit; the peer pastes the link, Enter, and clicks the box as soon as it shows (its input held) while the host types: (a) in the heading (round 3's case); (b) in the heading, then in item 2, by turns; (c) on a task inside a quote; (d) on a task inside a callout; (e) in the task's own line | (a) to (d): ticked on both sides at the first click; the host's words whole, once. (e): **the first click ticks nothing** on either side, the host's words arrive; a second click ticks | same | `final3-first-click-while-host-types`, `final4-first-click-{two-blocks,quote,callout}-while-host-types`, `final4-first-click-same-block-while-host-types` (open) | m3-final4-5a-while-host-types-peer-chromium, m3-final4-5a-two-blocks-peer-chromium, m3-final4-5a-callout-task-host-firefox | passes but for the recorded limit (1 below) |
| 1 keys during a join | keys typed at once after Enter on the link, as commenter and as editor, at fast and real timing; Enter, a click into the note at its first frame, then keys, as commenter and editor; round 3's title-bar cases | blind keys reach neither note on either side and are not suggested; the field names the note once joined. After a click into the note the keys arrive whole: live on the host for an editor, a suggestion for a commenter | same | `final4-blind-keys-{comment,edit}-{fast,real}`, `final4-click-into-note-then-type-{comment,edit}`, `final3-title-bar-first-frame-*` | m3-final4-1-blind-keys-edit-real-peer-chromium, m3-final4-1-click-then-type-comment-host-chromium | passes (keys typed blind are lost, the recorded trade-off) |

### What failed or looked wrong, ranked

1. **The host typing in the clicked task's own line drops the joiner's
   first click** (5a). Host writes `- [ ] Final task …`, shares (Can
   edit), clicks the end of that line; while the peer pastes the link and
   joins, the host types two short phrases there; the peer clicks the box
   as soon as it shows. After both settle the line is
   `* [ ] Final task … typed … one typed … two` on both sides: the host's
   words arrived, the tick did not; a second click ticks. 8 of 8 runs
   (suite 2, repeats 6), both browsers. This is the limit round 4
   records ("only an edit to that block itself does"); asserted as the
   person would see it, marked `open`. Case
   `final4-first-click-same-block-while-host-types`.
2. **A second share of a different note drops the first share's peer**
   (5b). Unchanged, `final-two-shares-*` open.
3. Recorded trade-off: keys typed blind during a join are dropped
   without a word (`final4-blind-keys-*`); nothing lands anywhere.
4. Intermittent in the suite only: `accept-settings-sides-edit`,
   `accept-c-live-bullet-d2`, `accept-wrap-probe-1000` (0/6 alone each).

## Final verification 3 (2026-10-31, tip 99f7acad)

The same subagent, on round 5's tip: worktree `/work/wt/final5`
(`wip/final5`), dev server `wt-final5-dev` on 5196, every run under a
systemd unit with the wrapper browsers, the same rules. New cases are
prefixed `final5-`, added to `accept-live-components.scenario.mjs`.

### The whole suite

`pnpm scenarios --browser both` (unit `wt-final5-suite`, started once
`gate-final3` had ended): **577/580 passed in 25 min 27 s wall** (43 min
56 s CPU, 99 min 46 s summed). The 4 open `final-two-shares-*` runs
failed as recorded (no other case is `open` now). 4 slow timing proofs
were not run.

| case | in the suite | alone | verdict |
|---|---|---|---|
| `accept-c-suggest-link-preview-ogp` (Firefox) | the suggested ogp.me card not drawn on either side within 5 s | failed 10 of 13 (Chromium 5/7, Firefox 5/6) | intermittent, environment: see 3 below |
| `accept-wrap-probe-1400` (Chromium) | one key path missed ✓ | 6/6 pass | intermittent (load) |
| `accept-file-exists-src_App_tsx-keep` (Chromium) | failed | 6/6 pass | intermittent (load) |

Ten slowest: the four `final-two-shares-*` runs (44.7–50.0 s),
`accept-chrome-settings-file-rounds` 38.8 s (Firefox) and 38.6 s
(Chromium), `acc3-caret-commenter-p2-item2-settled` 26.8 s and `-item2`
26.0 s (Firefox), `accept-c-live-link-preview-ogp` 24.3 s (Firefox),
`acc3-caret-commenter-p2-item2` 22.4 s (Chromium).

Groups, three times each in both browsers (the first with `--acceptance`):

| group | each run |
|---|---|
| `critic3` | 16/16 |
| `critic4` | 10/10 |
| `final-` | 62/62, and the 4 open `final-two-shares-*` failing |
| `final2-` | 42/42 |
| `final3-` | 20/20 |
| `final4-` | 28/28, including `same-block-while-host-types`, no longer `open` |
| `final5-` | 16/16, including my 7 new cases |

### The items

Items 2, 3, 4, 5b (but the open two shares), 6, 7, 8, 9, 10 and 11: their
cases all pass in the suite in both browsers; verdicts unchanged.

| item | what I did | Chromium | Firefox | cases | shots | verdict |
|---|---|---|---|---|---|---|
| 5a the kept first press | the round's twin cases: the host adds a same-text task above (`host-inserts-above`), deletes the clicked line (`host-deletes-pressed`), types in it (`host-edits-pressed`), splits a twin (`critic4-…-host-splits`), all during the join; the host typing in the clicked task's own line (`final4-…-same-block-…`); new: two peers ticking twin tasks at the same moment, the host ticking while a peer types in that line | inserted above: dropped (nothing ticked) in every run; deleted: nothing ticked; typed in: the pressed one ticked; split: the pressed one ticked; never another task in any run. Same block: ticked on both sides, the host's words whole. Two peers: both twins ticked on all three sides. Host ticks while the peer types: ticked, the peer's words whole in that line, none elsewhere | same | `final4-first-click-twin-tasks-*`, `critic4-first-click-twin-tasks-host-splits`, `final4-first-click-same-block-while-host-types`, `final5-tick-while-host-types-in-line`, `final5-two-peers-tick-twins-at-once`, `final5-host-ticks-while-peer-types-in-line` | m3-final5-5a-same-block-ticked-peer-firefox, m3-final5-5a-twin-inserted-above-dropped-host-chromium, m3-final5-5a-two-peers-twins-peer2-chromium, m3-final5-5a-host-ticks-peer-types-host-firefox | passes |
| 1 keys during a join | the round's `critic4-join-keys-*` (click into the note, Tab as editor, Enter twice, commenter) and `final4-title-bar-keys-before-first-frame`; my `final4-blind-keys-*`; new: keys at the joined note's first frame, no click, as commenter and editor at fast and real timing; Tab then keys as a commenter | the keys follow the focus: an editor's join puts the focus in the note at its first frame, so the keys are typed once at the caret, on both sides. A commenter's focus stays in the field, so the keys reach neither note and the field ends naming the note. A commenter's Tab lands on a title-bar button, so its keys go nowhere. Keys typed before the first frame stay in the field and are dropped | same | `final5-keys-first-frame-{fast,real}-{comment,edit}`, `final5-keys-tab-comment`, `critic4-join-keys-*`, `final4-*` | m3-final5-1-first-frame-keys-edit-host-firefox, m3-final5-1-first-frame-keys-comment-peer-chromium | passes, as the round describes |

### What failed or looked wrong, ranked

1. **A second share of a different note drops the first share's peer**
   (5b). Unchanged, `final-two-shares-*` open.
2. Looked: after Enter on the link, the same blind keys land in the note
   for an editor and nowhere for a commenter. An editor's join moves the
   focus into the note, a commenter's does not; this is consistent with
   "keys go where the focus is", but a person cannot tell the two apart
   without looking. A commenter's Tab after the join lands on a title-bar
   button, so keys typed then are dropped silently.
3. **`accept-c-suggest-link-preview-ogp` fails most runs alone now**
   (10 of 13, both browsers; `accept-c-live-link-preview-ogp` passes).
   - Over this session the dev server's log shows its own fetch of
     `https://ogp.me/` aborting on its 8 s timeout 19 times, while `curl`
     from the shell gets ogp.me in 0.1 s and the server's `/__preview`
     answers at once when asked directly.
   - In the failing runs the card never comes, even after the host
     accepts (shot in the run's output only).
   - The dev server is also asked for previews of every partial URL
     while the commenter types the suggestion (`https://o`, `https://og`,
     `https://ogp.`, `https://ogp.m`: 25 such requests, several failing
     DNS). I did not tell whether that or the server's own outbound fetch
     is what keeps the card away; I did not try an older tip to see
     whether round 5 changed it.
   - Recorded as environment-dependent, not as an editor regression,
     pending that check.
4. Intermittent in the suite only: `accept-wrap-probe-1400`,
   `accept-file-exists-src_App_tsx-keep` (0/6 alone each).
