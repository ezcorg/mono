# Stream D: video, audio and players in a note

## The problem

A note should play a clip from the vault, a talk, a YouTube video or a
SoundCloud track, and show a PDF, while the Markdown stays what anyone
would write by hand: in another viewer the note still reads (an image's
alt text, a link to the file, the URL). Nothing may phone a provider home
before the reader asks, nothing may be locked to one provider, and raw
HTML stays off (`markdown-options.ts`: `html: false`).

## The syntaxes, decided

No new syntax. Each case is a syntax the editor already parsed; only what
it shows changed.

| Written | Shows |
|---|---|
| `![a clip](clip.mp4)`, `![a clip\|400](media/clip.mp4)` | `<video controls>` over the vault file's bytes (an object URL, as images), 400px wide |
| `![[clip.mp4\|400]]` | the same, found by name as every embed is |
| `![talk](talk.mp3)`, `![[talk.mp3]]` | `<audio controls>` |
| `![[paper.pdf]]`, `![](paper.pdf)` | the browser's PDF viewer in a frame over the bytes |
| `![](https://example.org/clip.mp4)` | `<video controls preload="none">`: nothing loads until played |
| `https://youtu.be/dQw4w9WgXcQ` on its own line | the link, and under it YouTube's card; pressed, the player |
| `![](https://youtu.be/dQw4w9WgXcQ)`, `![The talk](…)` | the card in place of the image (its alt as the card's title) |
| `https://example.org/paper.pdf` on its own line | a "PDF" card that opens it in a new tab: never framed |
| `https://artist.bandcamp.com/album/name` on its own line | a Bandcamp card that opens the page in a new tab |
| `See https://youtu.be/… for the talk.` | a link, nothing more |
| `https://example.com/page` on its own line | a link (stream E's preview card will go here) |

Extensions: video `mp4 m4v mov webm ogv`, audio `mp3 m4a aac wav ogg oga
opus flac` (`VIDEO_EXTENSIONS`, `AUDIO_EXTENSIONS`, `mediaKindOf` in
`assets.ts`). Width comes from `|400` (or `|400x300`) in the alt or the
alias, the same `sizeOf` images use.

PDF: **the browser's own viewer**, not a first-page preview (that needs
pdf.js, a large dependency). The posture, honestly: it relies on the
browser having a viewer (Chromium, Firefox and Safari do; WebKitGTK, which
a Tauri app on Linux uses, has none, and shows nothing). Chromium refuses
to show a PDF in a *sandboxed* frame (tested: the frame stays an error
page whatever the tokens), so the frame has no sandbox. What it loads is
the vault's bytes typed `application/pdf` by the editor (never sniffed),
as a **`data:` URL**: its document has an opaque origin, so whatever the
bytes hold, the frame cannot reach the note (probed: Chromium shows the
PDF from a `data:` frame as from a blob). Past 1.4 MB (Chromium refuses a
frame URL over 2 MB, and base64 is a third longer) it falls back to a
same-origin object URL, still typed `application/pdf`. A reader turns it
off with `embeds.media`. **A PDF URL from the web is not framed**: its
server may answer HTML, which would then run unsandboxed; its card opens
it in a new tab (`noopener,noreferrer`).

## The own-line rule

One function, `ownLineUrl(paragraph)` in `rich-embeds.ts`: a paragraph is
"a URL on its own line" when its text, with spaces at either end trimmed,
is one `http(s)` URL with no whitespace, and either the whole of it is one
link whose `href` is that URL (a bare URL autolinked by the parser,
`<url>`, `[url](url)`, a pasted URL) or none of it is a link. Anything
else stays what it is: text around the URL, two URLs, a hard break, a link
whose text is not its URL (`[the talk](https://youtu.be/…)`). A paragraph
in a table cell is never embedded (a player would stretch the table);
paragraphs in lists, quotes and callouts are.

## The seam for stream E: cases

A URL on its own line (`ownLineUrl`) is asked through a list of cases, in
order, until one draws a card (`rich-embeds.ts`):

```ts
interface OwnLineCard {
    key: string                                   // the same key keeps the card across redraws and edits
    widget(view, getPos): HTMLElement              // drawn inside the paragraph, after its text
    destroy?(dom: HTMLElement): void
}
type OwnLineCase = (editor, href, paragraph) => OwnLineCard | null

addOwnLineCase(editor, myCase)   // after the player's; returns its removal; redraws
redrawOwnLines(view)             // ask every case again (data came in)
RichEmbeds.configure({ cases })  // or as an option
```

The first case is `playerCase` (a provider knows the URL and the reader
shows players); "providers empty" is that case's business only, so a
later case is asked whatever the players are. A case is synchronous: E's
returns null while a preview is being fetched and calls `redrawOwnLines`
once it is cached, then returns its card with a key naming the preview
(`link-preview:${href}:${fetchedAt}`). The widget's root gets the class
`ezco-mde-own-line-card`; ↓ from the URL's line focuses its first
`[tabindex="0"]` (or the root when it has a tabindex), so E's card is
reached by the keyboard as a player's is. The separator and trailing break
ProseMirror puts after it are hidden (no empty line under any card). An
`EmbedMatch` also carries `title` and `image`: a provider's card shows
them when given (a poster of the player's shape with an image).

E today (`/work/wt/e-previews`) draws its card from a plugin of its own,
between blocks (`side: -1` after the paragraph) and with its own rule
(`ownLineLink`). Moving it onto this seam would mean one rule, no
provider URL getting both a player and a preview, and its card kept
across edits above it (a widget between top-level blocks is redrawn as
its position moves); that is the lead's call when E lands.

## The provider interface

```ts
interface EmbedProvider {
    name: string                              // "YouTube"
    match(url: URL): EmbedMatch | null        // pure, no request
    src(match: EmbedMatch, context?: EmbedContext): string  // the player's address; `context` the note's colours at the press
    opensInTab?: boolean | ((match) => boolean)  // pressed, open `src` in a new tab instead of a frame
    sandbox?: string | null                   // default 'allow-scripts allow-same-origin allow-presentation'
    allow?: string                            // permissions policy
    referrerPolicy?: ReferrerPolicy           // default 'no-referrer'
    aspect?: number | { height: number } | ((match) => number | { height: number })
}
interface EmbedMatch { id: string; label?: string; title?: string; image?: string; [k: string]: unknown }
```

`createEditor({ embeds: { providers } })`, `DEFAULT_EMBED_PROVIDERS` by
default (`youtube`, `vimeo`, `soundcloud`, `bandcamp`, `codepen`,
`pdfProvider`, all exported so a host can pick some, wrap one or add its
own); `[]` for none. Inner editors (an embedded note, a comment) get the
same list.

## What is fetched, and when

- **At rest: nothing from any provider.** The card is drawn from the URL
  alone (the provider's name, the id or a label read from the path, the
  host the player would load from). No thumbnail, no oEmbed. The image
  syntax never puts a provider's URL in an `<img>` (that would be a
  request), with the players on or off.
- **On the press:** one iframe, the player's `src`. It is
  `credentialless` (none of the provider's cookies; ephemeral storage),
  `loading="lazy"`, `referrerpolicy="no-referrer"` except YouTube (below),
  sandboxed per provider, from the privacy-enhanced host where there is
  one (`youtube-nocookie.com`, Vimeo with `dnt=1`). It autoplays, since
  the press was the reader's request to play.
- **Escape or ×** removes the iframe (the player is gone, not paused).
- **Vault media:** read from the vault as bytes (no network at all).
  Remote media: `preload="none"`.

`credentialless` matters beyond privacy: the demo and the tests serve
the page with `Cross-Origin-Embedder-Policy: credentialless`, and under
it a provider's frame *without* the attribute is blocked
(`ERR_BLOCKED_BY_RESPONSE`, seen in the demo); with it, it loads.

## Sandbox and attributes per provider

| Provider | sandbox | allow | referrer | shape |
|---|---|---|---|---|
| YouTube | scripts, same-origin, presentation, popups | autoplay; encrypted-media; picture-in-picture; fullscreen | `strict-origin-when-cross-origin` | 16:9, a short 9:16 |
| Vimeo | scripts, same-origin, presentation, popups | autoplay; fullscreen; picture-in-picture | none | 16:9 |
| SoundCloud | scripts, same-origin, popups | autoplay | none | 166px, a set 450px |
| Bandcamp | scripts, same-origin, popups | autoplay | none | the horizontal player, 120px, in the note's colours (a page opens in a tab) |
| CodePen | scripts, same-origin, popups, forms, modals | fullscreen | none | 420px |
| PDF from the web | not framed: opens in a tab | | `noreferrer` | |

Why: every player runs script and reads its own storage
(`allow-scripts allow-same-origin`; the frame stays cross-origin to the
note, so same-origin grants it nothing of ours). `allow-popups` lets "watch
on YouTube", "open on SoundCloud" open a tab, which the reader expects;
none gets `allow-top-navigation`, so no player can navigate the note
away. A player whose `src` has the note's own origin (a host's own, the
tests') loses `allow-same-origin`: with both tokens it would be the note. CodePen's pens use forms and `alert`. YouTube's player now refuses
to play without a referrer (its "error 153"), so it gets the page's origin
only, never the path.

## Bandcamp

Bandcamp's player is addressed by an album's or track's number, which an
album page's URL (`artist.bandcamp.com/album/name`) does not hold. Reading
it from the page would be a request before the press, and the browser
cannot read that page cross-origin anyway. So:

- the player's own URL (Share → Embed gives `https://bandcamp.com/
  EmbeddedPlayer/album=…/`) on its own line is the horizontal player, its
  background and link colours the note's (`--ezco-mde-bg`,
  `--ezco-mde-accent`, read at the press);
- an album or track page shows its card (artist, title from the slug),
  and the press opens the page in a new tab. A host with a server (E's
  link-preview service can read `bc-page-properties`' `item_id`) can pass
  a Bandcamp provider of its own that builds the player instead.

## The node or the decoration

- **A URL on its own line: a widget decoration**, placed *inside* the
  paragraph at its end (`side: 1`), so the paragraph is untouched: the same
  node, the same link mark, serialized exactly as before. Inside rather
  than between blocks because ProseMirror compares a widget by its
  position: a top-level widget's position moves with every edit above it,
  which would redraw it and reload a playing iframe; inside the paragraph
  the position is local, and the test "keeps a loaded player while the
  note is edited elsewhere" holds the same iframe element across edits.
  A new node type was rejected: it would change what is serialized, or
  need a serializer that pretends to be a paragraph.
- **`![](url)` and vault media: the image and embed nodes' own views**
  (`image.ts`, `embed.ts`), since those nodes already own a view and an
  attribute set that round-trips.

## A fix on the way: bare URLs were rewritten

A bare URL (`https://youtu.be/x`) was written back as `<https://youtu.be/x>`
on the first save, and `[url](url)` as `<url>`: every note with a bare
URL changed when opened. The link mark now remembers how it was written
(`form`: `bare`, `angle`, `inline`, or null for one made in the editor,
written as before), from markdown-it's token `markup` (`link.ts`), and
the text inside a `bare` or `angle` link is written unescaped
(`state.inAutolink`, honoured by `text.ts`). Links typed or pasted in the
editor are written as they were (`<url>`), so the existing tests stand.
`bare` is kept only while the URL would read back as the same link among
what is now around it: linkify (the parser's own) must find exactly it,
from its first character to its last. Text typed straight after it
(`https://x.comabc`) or the space before it deleted (`wordhttps://x.com`)
writes it `<…>`. A link's text is kept as written (`normalizeLinkText`
is the identity), so a percent-encoded or IDN URL is no longer rewritten
`[decoded](encoded)`; `plainUrl` compares `normalizeLink(text)` with the
`href`. Tests: `link.test.ts`.

## Settings

- `embeds.players` (on): off, no player cards; a URL is a link, and
  `![](provider url)` a quiet card with the URL (never an `<img>`).
- `embeds.media` (on): off, vault video, audio and PDFs are quiet cards
  naming the file (the embed's is the card that opens the file).

Both declared in `EditorSettingsSchema`, read through `settingsOf`, and a
change redraws at once (the node views re-render only when one of these
two changed, so an unrelated setting does not restart a playing video).

## Keyboard

The card is a focusable `role="button"`. From the URL's line, ↓ goes into
its card (from the block under it, ↑ does); Enter or Space presses it; the
loaded player's frame takes the focus and Escape (or ×) unloads it,
returning the focus to the card; ↑/↓ leave the card for the URL's line or
the next block. A card held by `![](url)`: select the image (arrow onto it)
and press Enter or Space.

## Alternatives weighed

- **oEmbed / thumbnails at rest:** a request to the provider for every
  note opened. Rejected for the card; the card can show a title and image
  when a host interface (E) gives them.
- **A raw-HTML allowlist** (`<iframe src="https://www.youtube.com/…">`
  sanitized behind a setting): not needed. Every provider here is reached
  from its URL, which is also what reads well elsewhere. Not built.
- **A first-page PDF preview** with pdf.js: a heavy dependency for less
  than the browser's viewer gives.
- **A poster-sized card at rest:** a 16:9 empty box per URL; the card is
  one row at rest and grows to the player's shape when pressed (or is a
  poster when it has an image).

Dependencies added: none.

## Out of scope

Link previews for unknown URLs (stream E); other providers (a host can
add them); Bandcamp's compact player from a page URL without a server;
captions/tracks for vault video (`.vtt` beside the file); a play-from
timestamp for Vimeo; drag and drop of video files into the note (images
only, as before).

## Verified, and how

- `rich-embeds.test.ts` (browser): byte-for-byte round trips of every
  syntax above (with `|width`, a query string, text around a URL, a
  non-provider URL alone, a list and a quote, `www.` and email
  autolinks); the own-line rule over a mixed note (cards only for the
  three URL-alone paragraphs, links everywhere else), the card's box under
  its URL across the column; the built-in cards drawn with **no iframe and
  no resource entry for any provider host** (`performance.
  getEntriesByType('resource')`); a local fake provider whose player is a
  page of the test server: **zero requests to it until pressed**, then
  one, by `userEvent.click` and by the keyboard (↓ into the card, Enter;
  Space), the iframe's `sandbox`, `src`, `referrerpolicy`, `loading`, its
  16:9 box; Escape unloads and refocuses the card; the arrows leave it;
  the iframe survives edits elsewhere; the image-syntax card by Enter on
  the selected image and ×; the host's list honoured (`[local]`, `[]`,
  default); a case added after the player's, drawn once its data is in
  (`redrawOwnLines`), reached by ↓; no empty line under a card (the
  paragraph ends with the card); a web PDF and a Bandcamp page open a tab
  (`window.open` stubbed) and frame nothing; `embeds.players` off (link stays, quiet card, no `<img>`)
  and back on; vault `.mp4` and `.mp3` as `<video>`/`<audio controls>`
  over `blob:` URLs, sized 400px and 300px from alt and alias, metadata
  read (2 s), the PDF frame over a `data:application/pdf` URL with no
  sandbox; hit counts read only after the frame's `load` event; `embeds.media` off; a remote
  video with `preload="none"`; each built-in provider's `match`/`src`,
  sandbox and referrer policy.
- `visible.test.ts` checks the card, its play glyph, name and label.
- `embed.test.ts`: `![[paper.pdf]]` is now the PDF viewer, not a card.
- Shots of the demo (`embeds.md`, linked from the demo note), downscaled
  50% in `shots/`: `d-rest-*` (the five cards at rest, retaken after the
  review: no empty line under a card), `d-pressed-*`
  (YouTube and SoundCloud pressed and playing), `d-media-*` (the vault
  video, audio and the PDF viewer), light and dark, 1400 and 1000;
  `d-media-pdf-1400` (the vault PDF from its `data:` URL, after the
  review), `d-pressed-bandcamp-1400` (the horizontal player), `d-pressed-vimeo-1400`
  and `d-pressed-codepen-1400-dark` (below). Taken through this machine's
  TLS-re-signing proxy (`shot.mjs --ignore-https-errors`, added for it).
  Looked at: YouTube plays from `youtube-nocookie.com` with the origin as
  referrer; SoundCloud and Bandcamp load and show their players; the PDF
  viewer renders the fixture; video and audio controls show the 2 s
  length. Vimeo's player loads but says "Unable to play video" with
  `autoplay=1` in this headless Chromium (without autoplay it shows its
  poster and play button, checked apart); CodePen answers this machine's
  proxy with a Cloudflare 403 and `X-Frame-Options`, so its frame is the
  browser's error page around the chrome: the frame, the × and the shape
  are what that shot shows. At 1000 the demo's note column runs to the
  window's edge (the cards with it), as every block there does.

Fixtures (`src/test/fixtures/media/`, each under 14 KB): `clip.mp4` and
`talk.mp3` made with ffmpeg (`nix shell nixpkgs#ffmpeg-headless`; the
dev shell has none): `testsrc2` 320×180 at 12 fps for 2 s, x264 CRF 36;
a 440 Hz sine for 2 s, mono 22 kHz, 32 kbit/s MP3. `paper.pdf` is a
one-page PDF written by hand (a short script: catalog, page, one content
stream, Helvetica). `player.html` is the tests' local stand-in player.

## Untested or unverified

- The real providers' players were loaded only by eye in the demo
  (through the machine's TLS-re-signing proxy, `shot.mjs
  --ignore-https-errors`); the tests never reach a provider.
- Firefox and Safari: `credentialless` is Chromium's (others ignore it;
  a host with COEP there would see providers' frames blocked); Safari's
  PDF in an iframe over a `data:` URL is untested.
- WebKitGTK (eznote on Linux): no PDF viewer, so a vault PDF shows an
  empty frame; untested there.
