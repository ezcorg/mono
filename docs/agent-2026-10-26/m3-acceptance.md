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
