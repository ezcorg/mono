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
