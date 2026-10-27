# Stream E: Open Graph previews of links

Branch `wip/e-previews`. Screenshots in `shots/e-*.png` (50%, light and
dark, 1400 and 1000 wide).

## Problem

A link in a note is a string of characters. A URL put on a line of its
own is usually there to be seen: the reader wants to know what it is
without leaving the note. The editor cannot fetch pages itself (a browser
page cannot read other origins, and the editor is meant to run anywhere),
so the fetch has to come from the host, and what comes back must never
change the note.

## The interface

A `createEditor` option, documented in the README ("Link previews") and in
JSDoc (`LinkPreviewHost` in `src/lib/editor/link-preview/extension.ts`):

```ts
linkPreview: {
    fetch(url: string, signal: AbortSignal): Promise<{ title?, description?, image?, siteName? } | null>
    cards?: boolean      // the host's default for own-line cards (true)
    hover?: boolean      // the host's default for hover cards (true)
    cacheFile?: string | false
    identity?: string    // whose cache; comments.author by default
    timeout?: number     // 8000
    hoverDelay?: number  // 500
}
```

Without `linkPreview`, the extension is not built: nothing is fetched,
no card is drawn, and the settings do not show the "Link previews" group.
The editor package also exports the parser (`parseLinkPreview(html,
pageUrl)` and `decodeHtml(bytes, contentType)`) for hosts that fetch HTML
themselves. The editor sanitizes whatever the host returns: strings only,
trimmed and capped, and `image` kept only when it is an `http(s)` URL.

## The cache

`link-preview/cache.ts`. It is keyed by the URL without its `#fragment`
(also what is fetched). Each entry holds `fetchedAt` and the preview, or
`null` for a page that had none.

- A preview stays fresh for **7 days**; a null entry (the negative cache)
  for **1 day**. A stale preview is still drawn while it is fetched again,
  so a card never disappears just because it is old.
- A fetch that **fails** (throws, aborts, times out: offline, say) is not
  an answer. Nothing is stored, a stale preview stays, and the URL backs
  off in memory only (60 s, doubling to an hour), cleared at once by the
  browser's `online` event. (Before the review a failure was stored as null
  for a day: a note opened offline showed no cards until the next day.)
- One request per URL is in flight at a time. Later callers join it.
  **Four** fetches at most run at once (a queue). TODO: fetch only what is
  near the viewport.
- **8 s** timeout from when the fetch starts: the signal aborts, and a
  race ends the wait even if the host's fetcher ignores the signal.
- Kept as **one file** per identity in the vault:
  `.vault/state/<identity>/link-previews.json`, next to `reactions.jsonl`.
  The content is `{"version":1,"previews":{url:{fetchedAt (ISO),preview}}}`.
  It is read once, when the first link wants a preview. Writes are
  debounced (0.8 s) and merged with what is on disk; for each URL the newer
  `fetchedAt` wins. The read-merge-write is not locked against another
  process: a lost entry costs a refetch, no more. It holds at most 2000 entries, and the oldest are
  dropped first.
- **Why one file rather than one per hashed URL:** it costs one read at
  open and one write per burst of fetches. A synced vault carries one small
  file instead of hundreds. There is no hash function for two hosts to
  agree on. And a cache needs no per-entry atomicity: losing it costs a
  refetch.
- **Why under the identity:** the cache records which pages a person's
  notes made their machine fetch. That is personal state, like reactions,
  not something a shared vault should show other readers.
- **In memory** when there is no filesystem or no identity, or when the
  host passes `cacheFile: false`. Editors over the same file share one
  cache object. Editors without a file share one cache per host object. So
  two editors made with the same `linkPreview` fetch a URL once between
  them.

## Where a preview shows

**A URL on its own line** is decided at D's seam (`rich-embeds.ts`, see
below). The rule is D's `ownLineUrl(paragraph)`: a paragraph that is one
`http(s)` URL alone (spaces aside), bare, `<url>`, `[url](url)` or
unlinked. `[words](https://…)` alone on a line is a sentence, so it stays
inline. The walk is D's `ownLines(doc)`, which leaves out table cells,
code and front matter. Such a paragraph gets a **card drawn by the seam's
widget inside the paragraph, after its text**. The paragraph's text stays
editable and the Markdown is untouched.

- The card shows the site name (the host when the page gives none), the
  title, the description clamped to two lines, and the image on the right,
  cropped to the text's height. It uses the chrome's face and the
  context-menu surface and border, with no colour literals.
- The whole card is one `<a>`. A click or Enter follows the link through
  `followHref`, the same path a link in the note takes.
- The × (visible on hover or focus) writes the per-link marker.
- While the preview loads, nothing is drawn. A null result draws nothing.
  The widget's key is URL plus fetch time, so edits elsewhere keep the
  same element: the card appears once and does not flicker.

**Links in prose** never move the text. Their card floats (`popover()`,
bottom-start of the link):

- on **hover**, after `hoverDelay` (500 ms) and not before, if the
  preview has data;
- from the **link popover's "Preview" row**, at once and focused;
- from **Tab** with the caret in the link (not in lists or tables, where
  Tab indents or moves to the next cell). If the preview is not in yet,
  Tab waits for it and opens the card when it comes.

Escape closes the floating card and gives the note its focus back.

The **link popover** gets one extra row, depending on the link: "Preview"
(link in prose), "Hide preview" (an own-line URL with its card drawn, which
writes the marker), or "Show preview" (a marked link, which removes the
marker).

**Keyboard: one model, D's.** ↓ from the URL's line (or ↑ from the block
under it) focuses the card, as it does a player. Enter follows the link.
↑ and ↓ leave the card for the note (`leaveCard`), and Escape goes back to
the URL's line. Tab with the caret on an own-line URL is left alone.

### The seam with stream D (interactive embeds)

D's rule is "a URL on its own line: provider → player card; else → E's
preview card; else → the link as is". There is one implementation,
D's:
- `ownLineUrl` is the test and `ownLines` the walk.
- `cases` is the ordered list, `[playerCase, …]`.
- `ownLineCard` asks each case in turn.

Each case is `(editor, href, paragraph) => { key, widget(view, getPos),
destroy? } | null`.

E's card is `previewCase(cache)`, registered with `addOwnLineCase` in the
extension's `onCreate`, after the player's. It returns null until the
cache has the preview. When a fetch lands, the cache notifies the
extension, which calls `redrawOwnLines(view)` (batched to a frame), and
the seam asks every case again. Two more choices:
- **The marker** is checked at the seam: `ownLineCard` returns null for a
  paragraph whose link is `markedPlain`, so `{.nopreview}` stops the
  player as well as the preview. Tested.
- **No fetch for a provider's URL:** `fetchSoon` skips a URL `playerCase`
  draws, and the hover card skips any URL that has a card of its own.

E's `ownLineLink` is now just `ownLineUrl` plus `markedPlain`. It is used
for the link popover's row, the hover test and `linkAtCaret`, so there is
one URL test. My earlier `text.ts` hunk (autolink text written raw) was
identical to D's and was dropped in the rebase. `bareInSpan` is folded
into D's `form` serializer: a URL that is all of a `.nopreview` span is
written bare whatever its form. So the × on a pasted link (form null)
writes `[https://…]{.nopreview}`, not `[<url>]{.nopreview}`. Tested.
Since D, bare URLs stay bare on save, and the tests expect that.

## The per-link marker: `[https://…]{.nopreview}`

I chose a bracketed span over the angle-bracketed autolink. At first the
editor wrote every bare URL as `<https://…>` on save, so `<…>` could not
mean "plain". D fixed that (a link remembers its form). But `<url>`
still cannot mean plain, because it is a form writers choose
(markdownlint asks for it). A span is Pandoc's and Djot's syntax, the editor
already parses it (`span.ts`), it is visible in the file, and it says what
it means.

- `ExtendedLink`'s serializer writes a link that is all of such a span's
  text without brackets, `[https://…]{.nopreview}`, because linkify reads
  the URL back inside the span. Any URL linkify would not give back whole
  (trailing punctuation, brackets) keeps the default form,
  `[[url]{.nopreview}](url)`, which round-trips too.
- Writing and removing the marker merges with the span's other classes
  and attributes. A comment pin's id survives, though the span is split if
  it covers more than the link.
- While doing this I found and fixed a bug: text inside an autolink was
  escaped (`<https://x.com/a_b>` was saved as `<https://x.com/a\_b>`, which
  changes the address). `MarkdownText` now writes autolink text raw. There
  is a test.

## Disabling, the default, and the order

`previewsAllowed(editor, kind, link)` is one function, with the most
specific level first:

1. **per link:** the `{.nopreview}` marker, which means no card and no
   hover;
2. **per note, off:** `previews: false` in the front matter (also
   `no`/`off`);
3. **per reader:** the settings `linkPreviews.cards` and
   `linkPreviews.hover` (`EditorSettingsSchema`, read through
   `settingsOf(editor).chosen(...)`);
4. **per note, on:** `previews: true` applies only where the reader has
   not chosen: it beats the host's default, never the reader's "off";
5. **the host:** `linkPreview.cards` and `linkPreview.hover`;
6. otherwise **on**.

**Why on by default:** a host that wires `linkPreview` has already decided
the editor may reach the network for it. A URL put on its own line is put
there to be seen. The hover card waits for the pointer to rest, so it does
not get in the way. The quiet-chrome rule ("nothing beside the note until
asked") is kept: the card is under the URL the writer placed, inside the
note's column, and nothing appears beside the note.

## eznote

`src-tauri/src/link_preview/` has the `link_preview` command (`mod.rs`)
and the parser port (`parse.rs`). It is registered in `lib.rs`. It is
declared in `build.rs` through `AppManifest::commands`, so it needs the
capability file's `allow-link-preview` (added to
`capabilities/default.json`) rather than being open to every window. The
frontend (`src/App.tsx`) passes `linkPreview.fetch = (url) =>
invoke("link_preview", { url })`. The cache goes to
`~/Documents/eznote/.vault/state/<handle>/link-previews.json`.

What the command fetches, and its posture:

- `http(s)` only.
- A host that is or resolves to a non-public address is refused, **at
  every redirect hop**, so that a note received from someone else cannot
  make eznote probe the LAN or local services. The ranges are:
  - IPv4: loopback, private, link-local, CGNAT `100.64/10`, benchmarking
    `198.18/15`, reserved `240/4`, broadcast, multicast, unspecified;
  - IPv6: loopback, unique-local, link-local, site-local `fec0::/10`, and
    the forms that carry an IPv4 address (mapped, NAT64 `64:ff9b::/96`,
    6to4 `2002::/16`), judged by that address.

  IP literals are checked before the request. Names are checked by the
  client's own resolver (`ClientBuilder::dns_resolver` with
  `PublicResolver`), so the addresses checked are the ones connected to
  and **DNS rebinding is closed**. The cost is `no_proxy()`: through a
  proxy, the proxy resolves the name. TODO: honour a proxy the user
  configures, with the check moved to it.
- Redirects are followed by hand, at most 5.
- GET with `User-Agent: eznote/<version> (link preview)` and an `Accept`
  for HTML. No cookie jar, `referer(false)`, no credentials, and nothing
  from the note beyond the URL.
- `text/html` or XHTML only. It reads the first 512 KB, then drops the
  connection. 8 s per request and **15 s in all**
  (`tokio::time::timeout` around lookups, redirects, the body and the
  parse). The parse runs under `spawn_blocking`, off the async workers.
- It keeps nothing; the editor caches.
- The **image** is loaded by the webview straight from the image's host,
  with `referrerpolicy="no-referrer"`. That is one third-party request the
  command does not make. Proxying images through the command (as data
  URLs) would close that gap. That is a TODO.

**Dependencies:**

- **`reqwest` 0.13** (`rustls`, `charset`, no default features), chosen
  over `ureq`. Tauri commands are async on tokio, which is already in
  eznote's tree, so reqwest's async client fits without `spawn_blocking`.
  It gives timeouts, a `redirect::Policy::none()` for checked hops, and
  chunked body reads for the cap. The workspace already locks reqwest 0.13
  (witmproxy, ezfilter's e2e), so it adds no new versions. `ureq` would be
  smaller but blocking.
- **`encoding_rs`**, for the charset (it comes with reqwest anyway).
- **`url`** (already in the tree), for resolution and redirects.
- **`tokio`** `net`, `time` (in the tree), for the DNS check.
- **`anyhow`**, for context on errors.
- **The parser is hand-written**, not `html5ever`/`scraper`. Only a
  handful of head tags are needed. A scanner over at most 512 KB needs no
  tree, and keeping it the same as the TypeScript scanner means one set
  of fixtures proves both. `html5ever` is in eznote's tree through Tauri,
  but a tree builder is more than this needs, and `scraper` would add
  `selectors` and `cssparser`.
- The fixtures are **copied**: `src-tauri/src/link_preview/fixtures/` is a
  copy of the editor's `src/lib/editor/link-preview/__fixtures__/`
  (`*.htm` and `expected.json`). Both test suites assert every fixture
  against the same `expected.json`. If one copy changes, the other must be
  copied over.

## The demo

`link-preview-server.ts` is a Vite plugin (in `vite.config.ts`) serving
`/__preview?url=…` on the dev server. It uses Node's `fetch`, the editor's
own `parse.ts`, and the same caps and posture: http(s) only, private
addresses refused at each hop, at most 5 redirects, 8 s, 512 KB, HTML
only, a plain User-Agent, no cookies. It answers with JSON (`null` for no
preview) and logs refusals.

`src/App.tsx` passes a `linkPreview` that calls the route. The example
note (`src/example.ts`) has a "Link previews" section with
`https://ogp.me/` on its own line and in a sentence.

Checked against the real network through the sandbox's proxy:
`ogp.me` → title, description, `https://ogp.me/logo.png`;
`github.com/ezcorg/mono` → GitHub's card; `http://127.0.0.1:5178/` →
`null`, logged as "a private address".

## icanhaz-web: what it would need

`docs/next.md` defers an `http` capability on purpose: outbound HTTP is
the way data leaves the machine, and a grant over it needs a designed
scope, not an allow-list. Link previews would be its smallest consumer.

The scope I would propose: a capability `http.fetch-preview`, or a
general `http.get` grant narrowed to this use. It would allow only `GET`,
with no request body and no caller-set headers beyond a fixed
User-Agent. It would refuse every private, loopback and link-local
destination, at each redirect. The response would be capped (512 KB,
`text/html` only) and it would return **only the parsed preview**, never
the body, so a page cannot pass arbitrary data back through it. There
would be a rate and volume budget per grant (for example 60 fetches an
hour). The consent card would say plainly: "pages linked from your notes
will be fetched; the sites will see your IP address".

Host patterns (`*.example.com`) could narrow the grant further, but the
use case is "any page a note links to", so the honest default is
"any public host, GET, preview only". That is why it needs designing
rather than allow-listing.

Nothing was built; the editor side needs only a `linkPreview.fetch` that
calls it.

## Alternatives weighed

- **The marker as `<…>`:** rejected (see above).
- **A card in place of the URL** (the paragraph replaced by a node view):
  rejected, because it hides the text the writer typed and makes editing
  the URL awkward. The widget leaves the text alone.
- **A Markdown node for embeds** (`![](url)` style): it would write view
  state into the note.
- **Hover only, or popover only, for inline links:** I did both. Hover is
  for the pointer, the popover row and Tab are for the keyboard, and all
  three use one floating card.
- **Image cropping:** a near-square image is cropped to the card
  (`cover`); one wider than 3:2 (GitHub's 2:1 card) is shown whole
  (`contain`) in a wider frame (176 px). Cropped, it was a meaningless
  strip.
- **Twitter tags after `<title>`** (a literal reading of the brief):
  instead Twitter tags come before the page's own tags. A card's title is
  written for a card, while `<title>` carries the site's " | Site" suffix
  meant for a tab. Change the order in `parse.ts`/`parse.rs` (and the
  `twitter.htm` expectation) if the maintainer prefers the literal order.
- **One cache file per hashed URL:** rejected (see the cache section).

## Out of scope

- oEmbed and providers' players (stream D).
- Favicons.
- Proxying images through the host.
- Refreshing a card on demand ("refetch").
- Previews of wikilinks or vault files.
- A preview in the comment editors (the inner setup gets no
  `linkPreview`).

## Verified, and how

- **Parser:** `link-preview/parse.test.ts` runs 7 fixtures plus edge
  cases: og tags, title/description fallbacks, Twitter, relative and
  protocol-relative images, `<base href>`, single-quoted, unquoted and
  upper-case attributes, script, style and comment decoys, an unsafe
  `javascript:` image, a windows-1252 page, a header charset over a meta
  charset, `http-equiv`, an unknown label, truncation, stopping at the
  body, and a page with nothing. The Rust `parse.rs` tests run the same
  fixtures and the same expectations.
- **Browser** (`link-preview/link-preview.test.ts`, 29 tests, fake
  fetcher, no network):
  - the card is inside the URL's paragraph and sits under its text (rects),
    with the fake's site, title, description and image; the image is right
    of the text; the description is at most two lines; the chrome's font;
    the paragraph text and Markdown are unchanged;
  - nothing is drawn while loading; a null result draws nothing; the
    timeout aborts the signal;
  - one fetch across edits, `setContent`, and two editors sharing the
    host, with the card element kept across edits;
  - nothing is fetched or offered without `linkPreview`;
  - a null result is not refetched;
  - the cache file is written at `.vault/state/theo/link-previews.json`,
    read back by a new vault with **zero** fetches, and a stale
    (8-days-old) entry is drawn and refetched; nothing is written without
    an identity;
  - × writes `[url]{.nopreview}`, the card goes, and the Markdown
    round-trips; a note loaded with the marker fetches nothing; "Show
    preview" and "Hide preview" in the popover;
  - `previews: false` (no fetch, no card, no hover);
  - the `linkPreviews.cards` setting off and back to the default; host
    `cards: false`; host `hover: false`;
  - hover: no card before the delay, a card after it, below the link, the
    paragraph rect identical before and after, gone on leaving;
  - the popover's "Preview" focuses the card, Escape returns focus;
  - ↓ into the own-line card, Enter (`window.open` spied), Escape, and
    ↑/↓ in and out (D's model); Tab
    on an inline link;
  - autolink addresses with `_` and `*` round-trip.
- `visible.test.ts` has a new case for the card's parts (painted, with
  content; the × once focused).
- Shared suites: `layout`, `list-alignment`, `codeblock`,
  `comment-margin`, `rail`, `nav-layout`, `link-menu`, `wikilink`,
  `settings`, `text`, `span`, `front-matter` and `visible` are green.
  `settings` and `front-matter` each failed once under that load and
  passed alone. Whole `pnpm test:run`: 59 browser files, 622 tests (D's `rich-embeds` among them), and the Node route suite (5), all green, after the rebase onto D.
- `pnpm typecheck` passes; the library builds; eznote's frontend `tsc`
  and `vite build` pass.
- eznote Rust: `cargo check --all-targets`, `cargo clippy --all-targets
  -- -D warnings`, `cargo fmt --check`, and `cargo test --lib
  link_preview` (parser fixtures, private-address table, local URLs
  refused before any request).
- **Screenshots** from the demo with its middleware fetching the **real**
  pages (ogp.me, github.com). Chromium was run with
  `--ignore-certificate-errors` through a wrapper in `tmp/`, because the
  sandbox intercepts TLS with a CA Chromium does not trust; Node trusts it.
  I looked at each PNG: the card under the URL, the image cropped to the
  card, the floating card under its link with the text unmoved, the
  popover with its fourth row (which first overflowed tippy's 350 px cap;
  fixed), and the card gone with `{.nopreview}` in the Markdown output.

## Review fixes (second round)

A second reviewer's critique, fixed on this branch:

1. **Quadratic head scan in Rust** (`parse.rs`). `find_ci(html, "</head",
   lt) == Some(lt)` searched to the end of the page for every end tag
   (512 KB of `</a>` took about 85 s in release). Now it compares the
   prefix at `lt`, and `</header` no longer counts as the end of the head
   (as the TypeScript `\b` already did). The parse runs under
   `spawn_blocking`. Regression tests in both languages time a 512 KB page
   of end tags; Rust is well under the 1 s bound in debug and release.
2. **Failures are no longer cached for a day** (see the cache). The
   fragment is stripped from the key. `flush`'s unlocked merge is
   commented.
3. **`previews: true` sits below the reader's choice**, and is tested.
5. **Rust:** the resolver check closes DNS rebinding, the missing ranges
   are added, and there is a 15 s total timeout. **Parser, both
   languages:** the first `<base href>` wins (HTML's rule), and a tag cut
   off before its `>` (at the size cap) is dropped rather than taken
   truncated. Both are tested in both languages.
6. **Four fetches at a time**, tested with ten own-line URLs: at most four
   ran at once.
7. **Tab on an uncached inline link** keeps the press, waits for the
   fetch, and opens the card focused if the caret is still in that link;
   tested. **Wide images** are shown whole (see above); tested.

New tests besides those:
- an own-line URL in a list item;
- a URL with a fragment;
- Tab in a table cell: it moves to the next cell (in tables, as in lists,
  previews leave Tab alone);
- offline, then online;
- the demo route's handler (`link-preview-server.test.ts`, run in Node
  through `vitest.node.config.ts`, which `pnpm test:run` now runs too) over
  a fake network: redirects handled by hand, the User-Agent, no cookie,
  pages that are not HTML or are empty, private literals, names and
  redirects refused without a request, five redirects at most, and the
  512 KB cap.

The demo route still looks a name up apart from its fetch (Node's `fetch`
takes no resolver), so its rebinding window stays open, as the code says.
It is a dev server on the developer's own machine.

Item 4 waits for D to land on this branch: E's rule and card as a case of
D's seam, one keyboard model, `{.nopreview}` stopping D's player, and the
`text.ts` hunk and `bareInSpan` folded into D's.

## Unified with D's seam (item 4)

After D landed, I rebased onto `agent/editor-2026-10-26` with the branch
squashed to one commit. The own-line card is now a case of D's seam (see
"The seam with stream D").

New tests:
- a provider's URL gets its player, not a preview, and nothing is fetched
  for it;
- `{.nopreview}` stops the player, with or without link previews;
- the × on a pasted link writes `[url]{.nopreview}`;
- the keyboard test drives D's ↓/↑ model.

The `Tab`-to-card code and the widget after the paragraph are gone.

## Open questions

- An optional `linkPreview.image(url, signal) → Blob | null`, so a host
  (eznote's command) fetches the card's image too and the page talks to no
  third party. Accepted as a TODO (in `card()`); not built.
- eznote behind a proxy: the resolver check needs `no_proxy()`. Should
  the command honour a configured proxy, with the check moved there?

## Untested or unverified

- eznote in a window (no `tauri dev`: stream C owns the display). The
  command has not been invoked through Tauri, so the
  capability/permission wiring is checked by the build step only.
- A real network fetch from Rust: the tests only cover refusals; the happy
  path is exercised in TypeScript through the demo.
- The resolver's refusal is tested on `localhost` (from the hosts file).
  A public name that resolves to a private address is not tested, since
  that would need DNS. The demo route's rebinding window is open (see
  above).
- Touch devices (there is no hover; the popover row and the card itself
  still work).
- Very long notes with many URLs: every own-line URL is fetched once the
  note opens (four at a time, each at most once a week); there is no
  viewport gating yet (a TODO).
