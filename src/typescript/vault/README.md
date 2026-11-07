# `@joinezco/vault`

A folder of Markdown notes as a knowledge base, over any
[`@joinezco/storage`](../storage) filesystem: what links to what, full-text
search, comments as references between documents, text fragments,
reactions, note ids, and the `Vault` that keeps every index current. No
DOM, no ProseMirror: the editor takes these as interfaces from its host.

The files are the truth. Everything here is rebuilt from them and kept
current as they change. What syncs is a share's version log (below).

## One parse

A note is parsed once per change (`parseNote`): its front matter, which
lines are code, its headings, its top-level paragraphs and every link, by
markdown-it's block grammar with raw HTML off, as the editor configures it.
The link graph, the search index and the comment index all read that one
parse, so they agree with each other and with the editor on what a heading,
a fence and a link are. `scanLinks(text)` and `rewriteLinks(text, replace)`
are the parse's links and a byte-faithful rewrite of their targets.

## `Vault`

```ts
const vault = await Vault.open(fs, { identity: 'theo' }) // walks once; `new Vault(fs)` indexes in the background
vault.fs // the same filesystem, observed: writes through it update the indexes
vault.links // LinkIndex & LinkResolver
vault.search // FileSearch (storage's contract)
vault.files // FileOperations; rename keeps every link meaning what it meant
vault.versions // VersionLog
vault.comments // CommentIndex: references by what they are about
vault.reactions // Reactions: an identity's emoji on documents and references
```

Every index is asked through its contract. A vault keeps its own state in
one dot-directory, `.vault/` by default (`Vault.open(fs, { dir })`): the
version log and each identity's state under `.vault/state/<identity>/`.
Dot-directories are out of every index.

## Links

One grammar, used by the editor's parser and the index alike
(`links/syntax.ts`): wikilinks and embeds (Obsidian's syntax), Markdown links
and images, reference definitions, wikilinks in front matter; code is
skipped. A Markdown link is a path from its note. A wikilink is a name,
resolved as Obsidian does so existing vaults keep working: beside the note,
from the root, then by path tail anywhere, closest first. A rename moves the
file and rewrites links to it as qualified as they were written, fixes links
inside the moved note, and lengthens a wikilink the new name would capture.

Resolutions are kept, not recomputed: a note's links are resolved when it
is read, and resolved again only when a file appears or goes whose name
could change them (a wikilink is a name, so a new `plan.md` anywhere can
capture `[[plan]]`; a Markdown link is a path). Backlinks are a lookup, and
the dangling links a set kept as resolutions change.

## Comments

A comment is a document that references a range of another document. Any
note may hold **references**: an embed at the start of a line of a
top-level paragraph, `![[Plan#:~:text=ship%20it]]`, whose fragment is a
text fragment (the anchor `textFragmentFor` makes and `findTextFragment`
finds), a pin (`c-…`), a block id (`^abc`), a heading, or absent for the
whole document. Everything after the embed, the rest of its line and the
Markdown under it up to the next reference or the end, is the comment's
**body**; an embed with no body is a transclusion, not a comment. Written
back, a blank line separates the two (the embed is a paragraph of its own
in any Markdown editor); read, nothing has to: the body may follow on the
embed's own line. Code never starts a reference, nor does an embed inside
a quote or a list: the parse is the editor's.

```markdown
![[Plan#:~:text=ship%20it]]

Which release?

![[Plan#^abc]]

Done, I think.
```

`referencesIn(markdown)` reads them (`referencesOf(parsed)` given the
parse), `formatReference` and `spliceReference` write them back: one that
did not change goes back byte for byte. `vault.comments` (a `CommentIndex`)
answers `about(note)`, the references in other documents whose link
resolves to it, and `in(doc)`, what a document comments on, and
`update(ref, { link, body } | null)` changes or removes one where it lives,
refusing when the text is no longer what was read; removing the last thing
in a document removes the document. A rename rewrites the links in
references like any other.

A **reaction** is an identity's emoji on a document or one of its
references, kept as per-identity state rather than as a document:
`.vault/state/<identity>/reactions.jsonl`, or, for a comment (a document
under `comments/`, a ✅ resolving it included), in the comment's folder,
`comments/<note>/<identity>.<key>.reactions.jsonl` (the writer's device key, the only key a share admits it from), so it travels with the
comments (written through the vault's log, or `reactionWriter`); one JSON line each
(`{"at","doc","ref","emoji"}`; `ref` is the reference's link as
`referenceKey` writes it, without brackets or alias, null for the
document). `vault.reactions.on(doc)` reads every identity's; `toggle(to,
emoji)` adds or takes away the vault's own, given as `Vault.open(fs, {
identity })`; without one it is read-only.

## Search

`vault.search` is MiniSearch over every file's path and name and every
note's title, headings and text, from the parse; the snippet shown with a
hit is read from the file when the hit is asked for. `titleOf(path, note)`
is a note's title: `title:` in its front matter, else its first heading,
else its name.

## Notes

`isNote(path)` says what is parsed as prose (`md`, `markdown`, `mdx`).
`newNoteId()` makes ULIDs for a note's `id:`; `noteIdOf(text)` reads it;
`frontMatterOf(text)` is the YAML between the fences.

## Shares

A share is a snapshot of chosen files with a link, never the vault (RFC
§3.1): the entry note, what it embeds and the comments about it, linked
notes and history only when asked, forked into a store of its own with
its own version log.

```ts
const device = deviceKey() // the writer's Ed25519 key; the vault's log should sign as it
const share = await createShare(vault, { entry: 'notes/plan.md', store: memoryVfs(), device })
const link = await shareLink(share, { rights: 'comment', peers: [transport.address] })
replicateShare(share, transport) // serve the holders
// elsewhere
const theirs = await joinShare(link, { store, device: deviceKey(), transport })
replicateShare(theirs, transport, { peers: parseShareLink(link)!.peers })
await importShare(myVault, theirs) // copy out; again later to merge
```

- The share key's public half is its id; from its secret a contribute,
  then a comment, then a read secret are derived (`deriveSecrets`), each
  a key whose public half the signed metadata (`.vault/share.json`)
  lists. A link carries one (`r=`, `c=`, `w=`); its holder issues
  themselves a grant signed by it (`.vault/auth/`), which any replica
  verifies from the metadata.
- The share's log admits a version only by a device whose grant covers
  the path (`comment`: under `comments/`; `contribute`: anything), at
  home and on every replica, and nothing after the expiry.
- A replica answers a connection only once the key at its other end has
  presented a grant it verifies (`share.hello`): a link is what lets
  anyone read. Shares replicate on their own channel, and only their own
  paths.
- The admin secret is kept in a `KeyStore` (the host's, else
  `fileKeyStore`, `.vault/keys/`, never in a snapshot).
- `followShare` (on by default for the sharer) mirrors the vault's copies
  through the same replication over an in-page port.
- What a share covers (`covered(share, path)`) is its metadata's paths
  plus the **coverage records** in its auth log (each bound to its share
  id), signed by an admin: the sharer's follow covers what the editor
  says its person named by an explicit act (`Follow.name`; `taint` for
  what came in otherwise), never anything read from the note's versions. Every replica serves
  and takes only what it covers (storage's `scope`), and below
  `contribute` the log refuses anything else. Details:
  `docs/agent-2026-10-26/m5-share-coverage.md`.

Details: `docs/agent-2026-10-26/a-sync.md`.

## Test

```sh
pnpm test:run   # Node, against in-memory vaults and the fixture vault in src/__fixtures__
pnpm typecheck
pnpm build
```
