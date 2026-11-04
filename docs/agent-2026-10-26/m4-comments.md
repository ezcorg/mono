# Mission 4, stream `comments` (B2)

Branch `wip/comments`, worktree `/work/wt/comments`. Matrix:
`src/typescript/markdown-editor/scenarios/accept-comments.scenario.mjs`
(20 runs: 10 scenarios per engine). Budget 8 h; spent about 1.2 h by the
clock (16:48 to 18:00Z), across the lead's session restart: item 1
about 0.3 h, item 2 about 0.8 h, item 3 0.1 h (the matrix, the gates
and the note shared among them).

## 1. A comment does not reach the other peer

**Reproduced**, both browsers, both directions, edit and comment grants
(`c1-host-comments-peer-sees-{edit,comment}`,
`c1-peer-comments-host-sees-{edit,comment}`, first run before the fix:
8/8 failed). The host's comment never showed on the peer; the peer's
comment did not even show on the peer itself.

**Cause: not the share's paths.** `createShare` already covers the
note's comment folder (`comments/<note path>/`, a prefix in
`metadata.paths`) and the note's embeds and images at share time
(`shareClosure`; vault `share.test.ts` "holds the note, what it embeds
and the comments about it" proves both). Two editor faults:

- The sharer wrote a comment's document through the vault's `files`
  (straight to the store), past the version log. A share replicates
  versions, never bare files, so `followShare` never saw it.
- A joiner's `Comments` extension read and wrote the joiner's own vault
  (the demo's `?join` page: an empty memory vault), not the share's store
  that its editor shows: nothing was found, and its comment landed outside
  the share.

**Fix** (comments.ts, live/share.ts):

- `ShareStorage.heldComments(identity)`: while the editor's files are a
  joined share's store, a `Vault` over that store (`watch: false`, its
  own state dir `.vault/joined`) is the comment index, rebuilt when the
  share's log takes a file (a peer's comment arriving). `sourceOf` picks
  it over the host's index; the plugin view follows the source as a
  share is joined or left (`follow`).
- `writesOf`: a comment document is created and changed through the open
  note's version log when it keeps the path (the vault's for the sharer,
  the share's log for a joiner, whose `admit` applies the grant); with no
  log, as before (files, the index's `update`).
- `ShareStorage.mayComment()`: false for a read grant on the share's
  store; `author()` is then null, so no composer, no Comment in the
  selection menu (`c1-reader-cannot-comment`; the log would refuse it
  anyway).
- A commenter not live holds the note read-only (not focusable): the
  comment key reached the document and did nothing. Taken from the
  document while the selection is in the note (comments.ts), as are
  ⌥↑/⌥↓ and Escape (comment-gutter.ts).

**Not live** (decided): a comment is a file write, carried by the share's
sync whether or not the note is live (`c1-not-live-comment-replicates`:
the peer stops editing live, comments; the host gets it; the host's
comment reaches the not-live peer).

**Attachments:** covered at share time (the closure takes every embed
and image, recursively). **Open:** one added after sharing is not, since
the signed metadata's `paths` are fixed (only the comment folder grows,
being a prefix). Extending it needs the admin to re-sign the metadata: a
vault decision, recorded in SESSION.md.

**Open: reactions (and resolution) do not cross a share.** They live in
`.vault/state/<identity>/reactions.jsonl`, a hidden path the share policy
refuses. A ✅ on one side is not seen on the other. Needs a vault
decision (a per-identity reactions document in the comment folder, or a
hidden path admitted for `comment` grants). Not built: it changes the
storage and the share policy, outside this brief.

Verified: the six `c1-*` scenarios, both engines, each side opening the
other's thread from its tag.

## 2. The redesign, after study 01 "In the line"

### The reference, read

Study 01 (`#s1`, `makeEditor(e1, { icon: 'tag', counter: true })`), shot
light and dark at 1400 and 1000 (`m4-comments-2-reference-*`). Its rules:

- Commented text: an opaque amber tint (`--hl`), padded so fragments on
  neighbouring lines join; hover deeper, the open thread's deepest; a
  resolved range grey. Amber is for the highlight alone.
- The tag: a pill at the end of the range, in the line (inside a longer
  range that runs past it); the bubble and the message count past one.
  Ranges ending on the same character share it (a stack). Ink while open,
  blue while unread (opening clears it), half faded once resolved.
- Open: the thread in a card under the tag (284px, the paper, a hairline,
  the shadow), flipped to the right edge where it would overflow: never
  over the quote. The rest of the text recedes (34% ink), other ranges
  faint, other tags faded. Messages: avatar disc of initials, name, time;
  a Reply field and Resolve under the thread.
- Panel open (a toggle): margin cards level with each range's first line,
  bare, grey at rest, full ink hovered or active; the active one with its
  quote and the whole thread; the popover gives way to it.
- Keys: Escape closes; ⌥↑/⌥↓ step through all threads (and scroll to
  them); ←/→ within a stack.
- "Overlaps in lanes" is the rail studies' (02-06: the span bars stand in
  side-by-side lanes). Study 01 has no rail: overlapping ranges are told
  apart by their tags.

### What was built

- **Tags** (comment-gutter.ts, rewritten): widgets at each range's end,
  keyed by what they show; stacks; count; `is-open`, `is-unread`,
  `is-resolved`, `is-draft` (a comment being written or a kept draft:
  dashed, a press brings its composer back), `has-draft` (a reply
  drafted). Pressed on `mousedown` (the press redraws the tag, so no click
  would arrive). One thread open at a time; with the panel shown, a press
  looks at the comment (each in turn on a stack).
- **Decision: the tag replaces the gutter mark.** The study's tag says the
  same thing on the words themselves; two ways in would be noise. The
  annotation column stays, empty, as the note's right inset (layout
  unchanged).
- **Colours** (styles.ts, named meaning colours, light and dark):
  `--ezco-mde-comment-highlight`, `-hover`, `-strong`, `-faint`,
  `--ezco-mde-comment-resolved`, `--ezco-mde-comment-unread` (blue),
  `--ezco-mde-comment-action` (the amber's ink, for Resolve); ink is the
  note's `--ezco-mde-fg`. No literal in a component rule.
- **Spotlight**: `is-spotlit` on the note (a plugin attribute) while a
  thread is open or looked at.
- **The card**: under the range's last line, from the tag, or flush with
  the note's right edge (`under()`), 320px; one surface (the menus'
  surface, border, chrome shadow), messages flat on it; an avatar disc in
  the writer's tint (live mode's hash) before each byline; "Reply…" (opens
  our Markdown composer under the thread) and Resolve/Reopen under the top
  message. Nested threads, reactions, the chevron menu, folding, Open as
  file: unchanged.
- **Panel**: on request (⌘⇧M, palette, "Show in comments panel"), anchored
  by default (cards level with their text), grey at rest, ink when pointed
  at or looked at; over the note's edge as a list where there is no room.
- **Keys**: ⌥↓/⌥↑ (in the note's order, wrapping, one open at a time);
  Escape in the note closes, the caret left where it was. ←/→ in a stack:
  **not built** (our stack opens its threads one press at a time; TODO).
- **Unread**: this browser's view state (like drafts), per note in
  localStorage (`ezco-mde-comments-seen:<note>`): a note's first reading
  is taken as read in full; a message from someone else arriving after is
  unread until its thread is opened. `readFor` on the comments state says
  which note's comments were read, so the first reading is known.
- **Posting** focuses the note again (Escape then puts the new thread
  away, and typing goes on).

### Settings (docs/settings.md)

Kept, with new defaults: `comments.panel` off (quiet chrome, as the
study), `comments.anchored` on (the study's margin cards), `comments.inline`
off (the study's card; on, the earlier in-flow card, `comments.beside` as
before). The host's default layout is `float`; `layout: 'panel'` or
`'column'` start with the panel shown.

### Screenshots (docs/agent-2026-10-26/shots/, 50%)

- before: `m4-comments-2-before-{rest,open}-{light,dark}-{1400,1000}-chromium.png`
  (the gutter bubble, the panel shown at 1400, the in-flow card at 1000).
- reference: `m4-comments-2-reference-{rest,open,panel-active}-{light,dark}-{1400,1000}.png`.
- after: `m4-comments-2-after-{rest,open,panel}-{light,dark}-{1400,1000}-chromium.png`;
  Firefox from the matrix's acceptance run:
  `m4-comments-2-after-*-firefox.png`.

Seen: at rest, amber words with a grey tag after them, nothing beside the
note (as the reference). Open, the tag in ink, the card under the words'
last line, the rest of the note in grey ink (light and dark). Panel, the
card level with the words' first line, Reply… and Resolve under it; at
1000 the panel over the note's edge as a list.

### Tests

- vitest `comment-margin.test.ts` (43: rewritten for tags: their place
  after the range, the card under the last line, the surface and flat
  messages, the quick row, the avatar, Escape in the note, the stack,
  ⌥↓/⌥↑ stepping; the panel "on request"; the inline cases with
  `inline: true`), `settings.test.ts` (new defaults), `comments.test.ts`,
  `comments-feature`, `visible`: both engines pass.
- Scenarios (both engines): `c2-open-by-tag-and-escape`,
  `c2-alt-arrows-step`, `c2-overlapping-comments` (two tags, the overlap
  deeper, each opens its own), `c2-unread-from-peer` (the host's tag in
  the unread colour, the peer's own not, read once opened).
- The test surface: `state().comments` (threads, readFor, open, active,
  tags, unread).

## 3. A broader panel (decided, not built)

The panel could hold, besides comments: the share's people (now in the
live status's popover), suggestions pending (now inline, ✓/×), who wrote
what (now a tint toggle), activity (who changed or commented what, when).
Decision: **not now**. The redesign leaves room: the panel's head has a
title and a menu; it can become tabs ("Comments", "People", "Activity")
without moving the cards. Cost: People is a copy of the status popover's
list (about half a day); Activity needs an event feed the editor does not
have (the version log's authors and times, the live session's changes,
comment documents' names): a design of its own, two or three days. Only
the comments are built.

## Gates

- typecheck: clean. `pnpm build`: clean.
- vitest, Chromium: comment-margin, comments, comments-feature, visible,
  layout, list-alignment, codeblock, rail, nav-layout, settings,
  rendering, shortcuts: all pass. Firefox: the same set passes except
  three `codeblock.test.ts` cases that fail on the base commit too
  (SESSION.md).
- `--grep accept-comments`, both engines, 2 workers: 20/20.
- `--grep comment` (every scenario naming comments, 82): 80 pass, the 2
  open ones (`final-two-shares-comment`, open before) as before; two load
  flakes (`c1-not-live-comment-replicates` Chromium, `acc2-g-peer-away-comment`
  Firefox) pass alone.
- `pnpm test:run` (Chromium): 1193 passed, 8 failed; fixed since:
  `rendering` (4) and `shortcuts` (1), which assumed the panel shown by
  default (now the host asks for it there; 13/13). Alone:
  `link-preview` 37/37 and `presence` 7/7 (load flakes);
  `components.test.ts` "a contributor's fences named after hidden
  paths…" fails alone on the base commit too (not this stream's).

## What the lead must decide

- Reactions/resolution across a share (vault policy).
- Attachments added after a share is made (re-signing the metadata).
- Whether the panel default (off) and anchored default (on) stand.

## Fix round (after the critique at e2602b7f, cases at 9171e23c)

About 0.3 h by the clock (18:29 to 18:44Z).

1. **The comment-folder prefix leaked an unshared note's comments**
   (blocker). `comments/sharing/` is a prefix of `comments/sharing/secret/`
   (the comments on `sharing/secret.md`). Fixed in the vault: a folder
   entry of a share's `paths` holds only its own documents
   (`inFolderEntry`, exported): the share's `admit` refuses a version in
   a sub-folder, `shareClosure` takes only the folder's own documents, and
   the editor's `inShare` agrees. The sync's scope still matches by
   prefix (storage), so the vault is where the line is drawn; the refusal
   also stops a forwarded version. Unit test in `share.test.ts` ("keeps
   the comments on a note under the shared one's name out"); vault dist
   rebuilt; `c1-critic-unshared-note-comment-stays-home` green, both
   browsers.
2. **Escape after posting did not hold** (blocker). A later reading of the
   index looked again at the comment whose words were still selected
   (`exactly`), reopening it. That look now happens only on a note's first
   reading (a link followed before the index answered); a posted comment
   is revealed once, when a reading has it (`reveal` in the comments
   state). `c2-critic-escape-after-posting-stays-closed` green; the
   matrix's own Escape-after-posting steps no longer time out.
3. **A comment with no words here had no way in.** Comments on the whole
   note, or whose words were deleted, share one tag at the end of the
   note's first line ("N comments on the note or no longer in it"),
   which opens them at the top. `c2-critic-orphaned-comment-reachable`
   extended: the tag opens the card saying its words are gone. Not done:
   while the deleted words' selection stands, the orphan's card floats
   over the paragraph (recorded).
4. **Panel cards not grey at rest**: the message's read-only body set the
   note's ink; it inherits the card's now (`--ezco-mde-comment-quiet`, a
   token). Measured in `comment-margin.test.ts` (rest grey, looked-at ink).
5. **Stale docs**: README's layout paragraph and `comments.openOnClick`'s
   description now name the tag.
6. **Open, committed**: `c1-open-resolve-crosses-share` and
   `c1-open-attachment-added-after-sharing` (`open:` with their causes);
   `c1-attachment-at-share-time` proves an embed taken at share time
   reaches the peer. A joiner's reactions are read-only now (its index
   has no identity): React and Resolve are not offered where they would
   stay on one side.
7. Recorded, not done: every demo joiner is `guest`, and two joiners
   commenting in one minute make a conflict copy `authorOf` cannot read;
   the `comment` role may write any path under `comments/` (predates
   this); `updateReference` duplicates the vault's update (kept: the
   vault's writes past the log); the reference's departures: replies'
   thread frame is our nesting's frame in the accent, not blue as unread
   (TODO: give it the neutral border), the card is 320 px for our
   reactions row (the reference 284 px), and a flipped card keeps the
   note's 8 px inset.

Gates: matrix `accept-comments`, both browsers, 2 workers, twice: 28/28
and 28/28 passed, 4 open (2 per engine) failing as recorded. Shared
surface (comment-margin, comments, comments-feature, visible, layout,
list-alignment, codeblock, rail, nav-layout, rendering, shortcuts,
settings, share-open): Chromium 131/131; Firefox 129, the 2 failures
`codeblock.test.ts` cases that fail on the base commit. Vault: 113/113.

## Fix round 2 (the acceptance pass, cases at c8f25587)

About 0.4 h by the clock (19:00 to 19:23Z).

1. **Escape not page-wide.** While a thread is open, Escape, ⌥↑/⌥↓ and
   ⌘⇧M are taken from the document wherever the focus is (the body after
   a reaction, the theme switch), except a field (input, composer, code)
   or the note itself (ProseMirror has them there); with nothing focused,
   ⌥↑/⌥↓ are the note's too. A press on a tag brings the focus to the note.
   `accept-cm-2-reply-markdown-react-keys`, `accept-cm-2-study-look-*`
   (light and `--dark`) green.
2. **A reply posted on the peer closed its card.** A joiner's index is
   rebuilt when the share's log takes a file; a reading during the
   rebuild found no comments and dropped the open thread. Readings now
   wait for the rebuild (`heldComments`). `accept-cm-1n-reply-crosses`
   green.
3. **Chromium: the first press on a just-posted tag did nothing.** Two
   causes. The tag was replaced on each state change: its widget is now
   keyed by its comments alone and its look patched onto the same element
   (`applyLook`; a widget's own mutations are ignored by the view). And
   the posted thread opened *after* the reading that first had the comment,
   so a press made in between was undone or closed it: the comment is named
   for revealing before it is written, the reveal is dropped when the
   reader acts first, and `state().comments.revealing` says when one is
   pending (the matrix's `commentWithKey` waits on it). `accept-cm-2n-*`
   12/12 in Chromium in a row.
4. **1000 wide, ⌘⇧M put a list over the text.** Asked for with no room at
   the note's measure, the panel now narrows the note's column (to 400 px
   at least) and stands beside it, cards level with their text, as the
   study does; only where even that does not fit (under 640 px of room)
   does it go over the note's edge as a list. `accept-cm-2-study-look-1000`
   green.
5. **Open, committed** (`open:` with causes):
   `accept-cm-1-attachment-added-while-shared-renders-on-peer` and
   `accept-cm-1n-reaction-crosses`, beside `c1-open-*`.
   - *Extending a share* (a question for the maintainer): the paths are
     part of the signed metadata. Extending needs (a) the admin (the
     sharer, holding the share secret) to sign new metadata with the added
     path, a version number in it; (b) replicas to exchange metadata
     (`share.meta` exists, asked only at join) and take a newer signed one
     in place of theirs; (c) the scope of the running replication to
     follow it. Or: let a note's share cover, by rule, the files the
     note's current text embeds (the closure computed live, checked on
     each version), which needs no re-signing but makes the scope depend
     on the note's text. Which?
   - Reactions: as before (hidden path; vault decision).
6. **Design notes**: the replies' thread frame and the open reply count
   are neutral now (blue is unread's alone). Kept, with reasons: a
   reactions row and a reply count under every message (our nested
   threads and reactions; the study has one Reply field per thread, which
   we keep as "Reply…" at the thread's foot); margin cards do not quote
   the words (the card is level with them and the words are highlighted;
   TODO: the study's italic quote line in the active card); the card is
   320 px (our reactions row needs it; the study's 284).

Gates: `--grep accept-comments`, both browsers, 2 workers, twice: 46/46
and 46/46 passed, 8 open runs (4 per engine) failing as recorded.
Shared surface, Chromium: 123 passed, `visible.test.ts`'s link-preview
card failed once under the load and passes alone (7/7).
