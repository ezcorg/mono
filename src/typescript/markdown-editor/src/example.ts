// SPDX-License-Identifier: AGPL-3.0-only
export const file = `
# \`@joinezco/markdown-editor\`

This editor supports **Markdown** syntax.

## Features

### Bring-your-own-LLM

Use \`/settings\` to configure, \`ctrl + enter\` to trigger a completion

* [ ] \`TODO: actually use settings\`
* [ ] \`TODO: actually use llms\`

### Link previews

A URL on a line of its own gets a card, fetched by the host and kept as view state (the note stays as written):

https://ogp.me/

A link in a sentence, like [the Open Graph protocol](https://ogp.me/), shows its card when the pointer rests on it.

### Lists

#### Bullets

* Paragraphs
* Headings
* *Italic* and **Bold** text
* \`Inline code\`
* Links (auto-detected [example.com](http://example.com) and [manual](https://google.com)

#### Ordered

1. \`todo:\` Emojis
2. 

#### Tasks

* [x] Task 1 (Done)

* [ ] Task 2 (Pending)

  * [ ] Subtask 2.1

* [ ] Task 3

### Tables

| Header 1 | Header 2 | Header 3 |
|----------|----------|----------|
| Cell 1   | Cell 2   | Cell 3   |
| Cell 4   | Cell 5   | Cell 6   |

- [ ] \`TODO: fix pasting typical md syntax not producing tables\`

### Codeblocks

\`\`\`javascript
function greet(name) {
  console.log(\`Hello, \${name}!\`);
}

greet('World');
\`\`\`

- [ ] \`TODO: support registering/calling execution handlers for each file extension/mime\` (e.g. allowing to run files)

#### Language server support

Lazily-loaded language server support for Typescript/Javascript, Python, Rust, and Go.

\`\`\`python
def add(a, b):
  """Adds two numbers."""
  return a + b

print(add(5, 3))
\`\`\`

* [ ] \`TODO: support LSPs\`

  * [x] \`js/ts\`

  * [ ] \`python\`

  * [ ] \`rust\`

  * [ ] \`go\`


#### Virtual filesystem

Reference and change files in a document-local filesystem.

\`\`\`src/App.tsx
\`\`\`

Or only some of a file's lines, numbered as the file numbers them. Edits go back into the file where those lines are, even if they have moved since.

\`\`\`example.ts#L9-L11
\`\`\`

### Video, audio and players

Video and audio from the vault play in the note; a YouTube, Vimeo, SoundCloud, Bandcamp or CodePen URL on its own line is a card that loads the player when pressed. See [[embeds]].

### Comments

Select some text and choose **Comment** (or press ⌘⌥M) to start one beside it. A comment is a document of its own that quotes a passage of this one, so it travels with the file and reads as a document anywhere else.

Try editing the content!
`;
/** The demo's note of embeds (\`embeds.md\`): one of each, over the
 *  package's own test fixtures (\`src/test/fixtures/media\`). */
export const embedsNote = `# Embeds

Everything here is plain Markdown: another viewer shows the images' alt text, the files' links and the URLs.

## From the vault

A video, \`![a clip|480](src/test/fixtures/media/clip.mp4)\`:

![a clip|480](src/test/fixtures/media/clip.mp4)

A track, \`![[talk.mp3]]\`:

![[talk.mp3]]

A PDF, \`![[paper.pdf]]\`:

![[paper.pdf]]

## Players, loaded when pressed

Each URL on a line of its own. Nothing is asked of the provider until its card is pressed (Enter, Space or a click; Escape puts the card back). The × on a card or a loaded player removes the player and keeps the link (the line is written \`[url]{.nopreview}\`; the link's popover offers *Show player*); the arrows select a card, and Backspace or Delete removes it with its line.

https://www.youtube.com/watch?v=aqz-KE-bpKQ

https://vimeo.com/76979871

https://soundcloud.com/forss/flickermood

https://bandcamp.com/EmbeddedPlayer/album=2162872411/size=large/

https://codepen.io/team/codepen/pen/PNaGbb

https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT

The explicit form is the image syntax, \`![title](url)\`: the same card, its title the alt text (another viewer shows a link):

![Big Buck Bunny, the trailer](https://www.youtube.com/watch?v=aqz-KE-bpKQ)

Type \`/embed\` for a prompt that takes a link or a platform's embed code (\`<iframe src="…">\`), mapped back to the provider's URL; a frame from a host no provider knows is refused.

A URL with text around it, like https://youtu.be/aqz-KE-bpKQ here, stays a link.
`

/** The note the demo opens with sharing (`?peer`, `?iroh`): the flow in
 *  three lines. Its id names its live document. */
export const sharingNote = `---
id: demo-sharing
---

# Sharing a note, live

1. **Share it**: in the command palette (⇧⌘P, or ⌥⌘P in Firefox and Safari, unless a key is chosen in the settings), *Share this note…*, choose *Can edit*, Enter: the link is selected; copy it.
2. **Open the link in the peer**: in the Peer pane (\`?peer\`, or the palette's *Open a peer pane*) or another window with \`?iroh\`, the palette's *Open share link…*, paste, Enter.
3. **Edit together**: both are live already (the setting *live.auto*; with it off, the palette's *Edit live* in both): each one's caret shows in the other, and *Show who wrote what* tints each writer's text.
`
