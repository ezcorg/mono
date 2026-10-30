// The components the acceptance pass types, each as a person makes it:
// keystrokes from an empty paragraph after the shared note's list. `kind`
// names what the other side must draw (a CSS selector inside the new
// block), `md` a pattern its Markdown must hold. `u` makes each run's text
// fresh.

const k = (page) => page.keyboard
const type = (page, text) => page.keyboard.type(text, { delay: 35 })
const press = (page, key) => page.keyboard.press(key)
const pause = (page, ms = 400) => page.waitForTimeout(ms)

/** A real paste of `text` into the note: the page writes its clipboard
 *  (granted in Chromium, allowed after a click in Firefox), then Ctrl+V. */
export async function pasteIntoNote(page, text) {
    const ok = await page.evaluate((t) => navigator.clipboard.writeText(t).then(() => true, (e) => String(e)), text)
    if (ok !== true) throw new Error(`the clipboard refused the text: ${ok}`)
    await page.keyboard.press('Control+KeyV')
    await page.waitForTimeout(500)
}

export const components = [
    { id: 'bullet-d1', md: /^- Alpha \w+\n- Beta/m, sel: 'ul li', make: async (p, u) => { await type(p, `- Alpha ${u}`); await press(p, 'Enter'); await type(p, 'Beta') } },
    { id: 'bullet-d2', md: /^- Alpha \w+\n\s+- Nested/m, sel: 'ul ul li, ul li ul', make: async (p, u) => { await type(p, `- Alpha ${u}`); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Nested beta') } },
    { id: 'ordered-d1', md: /^1[.)] One \w+\n2[.)] Two/m, sel: 'ol li', make: async (p, u) => { await type(p, `1. One ${u}`); await press(p, 'Enter'); await type(p, 'Two') } },
    { id: 'ordered-d2', md: /^1[.)] One \w+\n\s+1[.)] Nested/m, sel: 'ol ol li', make: async (p, u) => { await type(p, `1. One ${u}`); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Nested two') } },
    { id: 'task-d1', md: /^[-*] \[ \] Todo \w+\n[-*] \[ \] Second/m, sel: 'input[type=checkbox]', make: async (p, u) => { await type(p, `- [ ] Todo ${u}`); await press(p, 'Enter'); await type(p, 'Second todo') } },
    { id: 'task-d2', md: /^[-*] \[ \] Parent \w+\n\s+[-*] \[ \] Child/m, sel: 'li li input[type=checkbox]', make: async (p, u) => { await type(p, `- [ ] Parent ${u}`); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Child todo') } },
    { id: 'lettered-d1', md: /^a\. Alpha \w+\nb\. Beta/m, sel: 'ol li', make: async (p, u) => { await type(p, `a. Alpha ${u}`); await press(p, 'Enter'); await type(p, 'Beta') } },
    { id: 'lettered-d2', md: /^a\. Alpha \w+\n\s+(1|a)\. Nested/m, sel: 'ol ol li', make: async (p, u) => { await type(p, `a. Alpha ${u}`); await press(p, 'Enter'); await press(p, 'Tab'); await type(p, 'Nested beta') } },
    { id: 'list-in-quote', md: /^> - Quoted item \w+/m, sel: 'blockquote li', make: async (p, u) => { await type(p, '> '); await type(p, `- Quoted item ${u}`) } },
    { id: 'heading', md: /^## Heading \w+/m, sel: 'h2', make: async (p, u) => { await type(p, `## Heading ${u}`) } },
    { id: 'quote', md: /^> Quoted \w+/m, sel: 'blockquote', make: async (p, u) => { await type(p, `> Quoted ${u}`) } },
    { id: 'callout', md: /^> \[!\w+\]/m, sel: '[data-callout], .callout, [class*=callout]', make: async (p, u) => { await type(p, '/callout'); await pause(p); await press(p, 'Enter'); await pause(p, 600); await press(p, 'Enter'); await pause(p); await type(p, `Callout body ${u}`) } },
    { id: 'callout-fold', md: /^> \[!note\]- Folded \w+/m, sel: '[data-callout], .callout, [class*=callout]', make: async (p, u) => { await type(p, '> '); await type(p, `[!note]- Folded ${u}`) } },
    // A suggested fence is a card (a widget runs no CodeMirror), by design.
    { id: 'code-lang', md: /^```ts\nconst \w+ = 1\n```/m, sel: '.cm-editor', suggestedSel: '.ezco-mde-suggestion-fence', make: async (p, u) => { await pasteIntoNote(p, '```ts\nconst ' + u + ' = 1\n```') } },
    { id: 'code-two', md: /^```ts\nconst \w+ = 1\n```\n+```py\nprint\(2\)\n```/m, sel: '.cm-editor', suggestedSel: '.ezco-mde-suggestion-fence', make: async (p, u) => { await pasteIntoNote(p, '```ts\nconst ' + u + ' = 1\n```\n```py\nprint(2)\n```') } },
    { id: 'table', md: /^\|.*\|\n\|\s*:?-+/m, sel: 'table', make: async (p, u) => { await type(p, '/table'); await pause(p); await press(p, 'Enter'); await pause(p, 600); await type(p, `Cell ${u}`) } },
    { id: 'math-block', md: /\$\$[\s\S]*E = mc\^2[\s\S]*\$\$/, sel: '.katex, [class*=math]', make: async (p, u) => { await type(p, `Formula ${u}`); await press(p, 'Enter'); await type(p, '/math'); await pause(p); await press(p, 'Enter'); await pause(p, 600); await type(p, 'E = mc^2') } },
    // The block exists already: a suggested property is a card after it,
    // and accepting it adds no block.
    { id: 'front-matter', start: 'frontmatter', md: /^tags: shared-\w+$/m, sel: '.ezco-mde-front-matter', suggestedSel: '.ezco-mde-suggestion-properties', grows: false, make: async (p, u) => { await press(p, 'End'); await press(p, 'Enter'); await type(p, `tags: shared-${u}`); await press(p, 'Escape') } },
    { id: 'link', md: /\[Example \w+\]\(https:\/\/example\.com\/\w+\)/, sel: 'a[href*="example.com"]', make: async (p, u) => { await type(p, `See [Example ${u}](https://example.com/${u}) here`) } },
    // The peer (`?join`) holds only the shared note: `[[READ` and Enter
    // links `READ` (its menu offers no README), whoever types it.
    { id: 'wikilink', md: /\[\[READ/, sel: '[class*=wikilink], a', make: async (p, u) => { await type(p, `Read ${u} `); await type(p, '[[READ'); await pause(p, 800); await press(p, 'Enter'); await pause(p) } },
    { id: 'link-preview', md: /^<?https:\/\/example\.org\/\w+>?$/m, sel: 'a, [class*=preview], [class*=card]', make: async (p, u) => { await type(p, `https://example.org/${u}`); await press(p, 'Enter') } },
    { id: 'embed-youtube', md: /^<?https:\/\/www\.youtube\.com\/watch\?v=\w+>?$/m, sel: '[class*=embed], [class*=card]', make: async (p, u) => { await type(p, `https://www.youtube.com/watch?v=dQw4${u}`); await press(p, 'Enter') } },
    { id: 'embed-two', md: /youtube\.com\/watch\?v=a\w+>?\n+<?https:\/\/vimeo\.com\/\d+/m, sel: '[class*=embed], [class*=card]', make: async (p, u) => { await type(p, `https://www.youtube.com/watch?v=a${u}`); await press(p, 'Enter'); await type(p, 'https://vimeo.com/76979871'); await press(p, 'Enter') } },
    // A URL in a list item gets no card in the note itself (the base,
    // recorded in the acceptance pass): nothing to draw for its suggestion.
    { id: 'embed-in-list', known: 'a URL in a list item gets no card, suggested or not (the base)', md: /^[-*] <?https:\/\/www\.youtube\.com\/watch\?v=b\w+/m, sel: 'li [class*=embed], li [class*=card]', make: async (p, u) => { await type(p, `- https://www.youtube.com/watch?v=b${u}`); await press(p, 'Enter') } },
    { id: 'embed-note', md: /^!\[\[README\.md\]\]/m, sel: '[class*=embed]', make: async (p, u) => { await type(p, `Embedded ${u}`); await press(p, 'Enter'); await pasteIntoNote(p, '![[README.md]]') } },
    // An image's text is its alt.
    { id: 'image', md: /!\[Logo \w+\]\(https:/, sel: 'img', textIn: 'alt', make: async (p, u) => { await pasteIntoNote(p, `![Logo ${u}](https://upload.wikimedia.org/wikipedia/commons/4/47/PNG_transparency_demonstration_1.png)`) } },
    { id: 'footnote', md: /\[\^1\][\s\S]*\[\^1\]: /, sel: 'sup, [class*=footnote]', make: async (p, u) => { await type(p, `Claim ${u}[^1]`); await press(p, 'Enter'); await type(p, '[^1]: The source.') } },
    { id: 'math', md: /\$x\^2\$/, sel: '.katex, [class*=math]', make: async (p, u) => { await type(p, `Area ${u} is $x^2$ here`) } },
    { id: 'divider', md: /^(---|\*\*\*|___)$/m, sel: 'hr', make: async (p, u) => { await type(p, `Above ${u}`); await press(p, 'Enter'); await type(p, '---'); await pause(p); await press(p, 'Enter'); await type(p, 'Below') } },
    { id: 'marks', md: /\*\*bold\*\* \*italic\* ~~strike~~ `code`/, sel: 'strong, em, s, del, code', make: async (p, u) => { await type(p, `Marks ${u} **bold** *italic* ~~strike~~ \`code\` end`) } },
]
