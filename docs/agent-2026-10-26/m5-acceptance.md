# Mission 5: acceptance passes

## eznote-2 (2026-11-06)

Branch `wip/eznote-2` at `eb950e8b`, my dev server on 5219, the demo
(`?timing=fast`, stop delay 500 ms). eznote itself was not built or run
here: the builder measured it (m5-eznote-2.md, "Measured in eznote"), and
the brief said not to. So item 1 is accepted on the demo in Chromium and
Firefox, from the test surface (`state().languageServers`) and the
diagnostics drawn. WebKitGTK's memory after a stop rests on the builder's
numbers alone.

### Item 1: the TypeScript worker stops when its last fence is gone

Matrix: `scenarios/accept-eznote-2.scenario.mjs`. The builder's two
cases and my four all ran in both browsers, light and dark, with 2
workers: 12/12 passed each time.

| case | what was done (real keys and clicks) | Chromium | Firefox |
|---|---|---|---|
| `accept-eznote-2-demo-walk` (the item) | new note, a paragraph, ```` ``` ```` + `ts` typed into the fence's field, `const answer: number = 'forty-two'`: server `running`, 1 view, the error underlined. Click at the end of the paragraph, Ctrl+Shift+End, Backspace: no fence, server gone. A new prose-only note: none. Back to the first note: none. Ctrl+End, Enter, a new ```` ```ts ```` fence with the error: a new server running, the error underlined. | pass | pass |
| `accept-eznote-2-two-fences-delete-one` (neighbour) | two ```` ```ts ```` fences with a paragraph between them: 1 server, 2 views. The second fence deleted (from the end of "Second." to the end): 1 view, still running. A type error typed into the fence that is left: underlined. | pass | pass |
| `accept-eznote-2-fence-in-list-item` (neighbour) | "Intro.", `- an item`, Enter, ```` ```ts ```` in the new item: the fence is in the list (indented in the Markdown), running, the error underlined. From the end of "Intro." to the end deleted: no fence, server gone. | pass | pass |
| `accept-eznote-2-undo-brings-fence-back` (neighbour) | fence with the error, deleted, server gone; Ctrl+Z: the fence is back, a server is running with 1 view, the error underlined again. | pass | pass |

Shots (50%): `shots/m5-accept-eznote-2-walk-diagnostic-{light,dark}-{chromium,firefox}.png`
(the red underline under `answer`), `-walk-new-fence-light-*` (the
new fence's diagnostic after the stop), `-two-fences-one-left-light-*`,
`-list-fence-light-*`, `-undo-light-*`.

### Item 2: icon candidates on a contact sheet

I opened `shots/m5-icon/index.html` from disk in Chromium (1500 px wide,
the full page) and looked at it in parts. I also read the SVGs, checked
the PNG sizes, and checked the history of `src/apps/eznote/src-tauri/icons`.

| what the brief asks | seen |
|---|---|
| five or six directions, as SVG | six (A Note, B Heading, C The e, D Three strokes, E The line being written, F Haiku); an SVG for every PNG in `svg/`, with `make.py` as the source |
| each at 16, 32, 128, 512 px | yes. The PNGs are true size (checked 512x512 and 16x16). The sheet shows 512 at 160 px and adds 4x pixel views of 32 and 16 |
| light and dark | yes: a light and a dark panel for each candidate |
| as an app icon in a dock-sized rounded square, and bare | yes: the tile is macOS's 412/512 grid, a plain `rx` rounded rect (not Apple's continuous-curve squircle); bare is the lines alone |
| on one page | yes |
| a line each on what the lines stand for and how it holds at 16 px | yes, for all six. They match the pixels: e.g. A's 16 px SVG is bars of 8, 8, 4 at x=4, 2 px thick, 2 px apart |
| the app's icon not replaced | yes: `src/apps/eznote/src-tauri/icons` was last touched by `3eea7fe0`, before the stream |

Judged as the maintainer would: the six are clearly different from
each other at 128 and 512. At 16 px, A, C, D and F each keep a
silhouette of their own. B's 1 px hairlines are faint (the sheet says
so). E is A in a monochrome menu bar (the sheet says so). D's brush
strokes are good at 512 and plain bars below 128. All of them are three
horizontal lines, bold, with no branding except C's hidden "e".

Shots: `shots/m5-accept-eznote-2-icon-sheet-chromium.png` (the whole
page, 50%, 64 colours) and `-icon-tofu-chromium.png` (D's section).

### What failed or looked wrong, ranked

None of these is a failure of either item.

1. **Item 2, minor: D's text shows "三" as a missing-glyph box** where
   no CJK font is installed. This machine has none (`fc-list` lists no
   CJK font), and Chromium draws a tofu box twice in D's lines. A Mac
   has the font, so the maintainer will likely see it right. An inline
   SVG of the character, or "the character for three", would not depend
   on fonts. Steps: open the sheet on a machine with no CJK font.
   (`m5-accept-eznote-2-icon-tofu-chromium.png`)
2. **Item 2, minor: the true 512 px render is not on the page.** It is
   shown at 160 px, and the PNG is not linked. To see 512 at size,
   the maintainer has to open `png/*-512.png` by hand. Linking each
   figure to its PNG would fix it. Related: on a Retina screen the 16
   and 32 px figures are upscaled by the browser. The 32 px image is
   the real 16 pt at 2x, and the sheet does not say so.
3. **Neighbour (not the stream's code), Firefox:** after Ctrl+Z restores
   a deleted fence, the restored selection (paragraph end to the end)
   is drawn as the native blue highlight over the code window's chrome.
   That covers the `TS` badge, the tab's x, the `+` and the line
   number, and a "..." button shows below the block. Chromium draws
   nothing there. Case `accept-eznote-2-undo-brings-fence-back`,
   `m5-accept-eznote-2-undo-light-firefox.png`. The server part of the
   case passes. This is the editor's selection drawing around a code
   block, not this stream's.
4. **Neighbour (not the stream's code), both browsers:** ```` ``` ````
   typed in a new, empty list item leaves the item's empty paragraph
   above the fence. The Markdown is `- an item\n-  \n\n  ```ts…`, a
   bullet with nothing on its line and the fence below it. A person
   would expect the fence to take the empty item's place. Case
   `accept-eznote-2-fence-in-list-item`,
   `m5-accept-eznote-2-list-fence-light-firefox.png`. The fence-creation
   input rule predates this stream.

The builder's note checked against what I saw: the stop on the last
view, the restart on a new fence, a server kept through a note switch
while another note's code uses it (their case), and the sheet's 16 px
lines all match. The eznote memory figures were not re-checked
(not run, as briefed).

### Verdicts

- **Item 1 (the TypeScript worker stops when its last fence is gone):
  passes as asked**, in both browsers, with all three neighbours
  passing on the server. On the demo only; eznote was not run.
- **Item 2 (icon candidates on a contact sheet): passes as asked.**
  Two minor presentation points (1, 2 above).
