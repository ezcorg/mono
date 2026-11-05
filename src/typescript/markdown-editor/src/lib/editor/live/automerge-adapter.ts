// SPDX-License-Identifier: AGPL-3.0-only
import { Extension, Mark as TiptapMark, Node as TiptapNode } from '@tiptap/core'
import type { Mark, MarkSpec, Node, NodeSpec, Schema } from '@tiptap/pm/model'
import { EditorState, Plugin as PMPlugin, type Plugin, type Transaction } from '@tiptap/pm/state'
import { AddNodeMarkStep, AttrStep, DocAttrStep, RemoveNodeMarkStep } from '@tiptap/pm/transform'
import { next as am } from '@automerge/automerge/slim'
import { SchemaAdapter, syncPlugin, type DocHandle, type MappedMarkSpec, type MappedNodeSpec } from '@automerge/prosemirror'

// ==============================================================================
// The editor's schema in Automerge's rich text, through `@automerge/prosemirror`
// ==============================================================================
//
// `@automerge/prosemirror` keeps a document as one Automerge text: characters
// and, between them, *block markers* (`{type, parents, attrs, isEmbed}`), with
// marks over ranges. A ProseMirror node becomes a marker at its start; where
// it ends is not recorded, it is implied by the next marker (and `parents`
// rebuilds the nesting). Its `SchemaAdapter` maps the editor's nodes and
// marks onto markers and mark names.
//
// The adapter here is generated from the editor's own schema rather than
// written node by node, so every node and mark is covered, including those a
// later extension adds:
//
// - every node but `doc` and `text` is a block of its own name, its attrs
//   carried whole (`fromProsemirror`; the library never calls `fromAutomerge`
//   for nodes, it copies a marker's attrs onto the node as they are);
// - an inline leaf (wikilink, embed, image, footnote reference, hard break)
//   is an *embed* block, a marker standing for the node with nothing after it;
// - every mark is a mark of its own name, its attrs JSON in the mark's value
//   (a mark's value must be a scalar).
//
// What the model cannot say, the measurements in `bakeoff.test.ts` show: an
// inline node *with content* (`mathInline`, whose TeX is its text) has a
// start marker and no end, so the text after it in the paragraph is read
// back into it.
//
// The binding builds a schema of its own from the spec (adding `isAmgBlock`
// and `unknownAttrs` to every node, and `unknownLeaf`, `unknownMark` and an
// unknown block). A Tiptap editor's schema is Tiptap's, so `AutomergeSchema`
// below adds the same attributes and nodes to the editor, and
// `automergeAdapter` re-points the adapter's mappings at the editor's own
// node and mark types (the library compares types by identity).

/** The attributes the binding adds to every node. */
export const AUTOMERGE_ATTRS = ['isAmgBlock', 'unknownAttrs', 'unknownBlock', 'unknownParentBlock'] as const

/** The node that stands for a block this schema does not know. */
export const UNKNOWN_BLOCK = 'amUnknownBlock'

/**
 * The editor's side of the binding: the attributes `@automerge/prosemirror`
 * keeps on every node (whether a node has a marker in the text, and the
 * attrs it does not know), and the nodes and mark it uses for what the
 * schema does not know. Never rendered and never written to Markdown.
 *
 * TODO: the unknown block, leaf and mark have no Markdown serializer; a peer
 * with a newer schema would make the note unsavable here. Write them as
 * their text, or refuse the session, once there is a second schema.
 */
export interface AutomergeSchemaOptions {
    /**
     * Every node a block of its own: `isAmgBlock` true by default, so a node
     * made in the editor (a divider, a table, a list given a new marker)
     * has a marker in the text from the start, as a node read from
     * Automerge has. Off, the binding decides from the node's place in the
     * tree whether it needs one, and a container's attrs (a list's marker,
     * its start), a divider and a table's rows are lost (the bake-off's
     * "as parsed" column). The document's own node never is a block.
     */
    everyNodeABlock: boolean
}

export const AutomergeSchema = Extension.create<AutomergeSchemaOptions>({
    name: 'automergeSchema',

    addOptions() {
        return { everyNodeABlock: true }
    },

    addGlobalAttributes() {
        const nodes = this.extensions.filter((extension) => extension.type === 'node' && extension.name !== 'text').map((extension) => extension.name)
        const attributes = (isBlock: boolean) => ({
            // `keepOnSplit: false`: the half of a split block that is new
            // takes the default, never the other half's unknown attrs.
            isAmgBlock: { default: isBlock, rendered: false, keepOnSplit: false },
            unknownAttrs: { default: null, rendered: false, keepOnSplit: false },
        })
        return [
            { types: nodes.filter((name) => name !== 'doc'), attributes: attributes(this.options.everyNodeABlock) },
            { types: ['doc'], attributes: attributes(false) },
        ]
    },

    addExtensions() {
        return [
            TiptapNode.create({
                name: UNKNOWN_BLOCK,
                group: 'block',
                content: 'block+',
                addAttributes: () => ({
                    unknownParentBlock: { default: null, rendered: false },
                    unknownBlock: { default: null, rendered: false },
                }),
                parseHTML: () => [{ tag: 'div[data-unknown-block]' }],
                renderHTML: () => ['div', { 'data-unknown-block': 'true' }, 0],
            }),
            TiptapNode.create({
                name: 'unknownLeaf',
                group: 'inline',
                inline: true,
                atom: true,
                addAttributes: () => ({ unknownBlock: { default: null, rendered: false } }),
                renderHTML: () => ['span', { 'data-unknown-leaf': 'true' }],
            }),
            TiptapMark.create({
                name: 'unknownMark',
                addAttributes: () => ({ unknownMarks: { default: null, rendered: false } }),
                renderHTML: () => ['span', { 'data-unknown-mark': 'true' }, 0],
            }),
        ]
    },
})

/**
 * A node's attrs as a marker carries them: the binding's own left out,
 * `undefined` (which Automerge cannot hold) as `null`, and a string as an
 * `ImmutableString`. Automerge 3 makes a plain string collaborative text,
 * so a changed attr (a fence's language from `ts` to `js`) arrives as a
 * character splice inside the marker, which the binding (0.2.0) cannot
 * apply to the node ("Cannot delete property '1' of [object String]"); an
 * immutable string is replaced whole. The binding turns it back into a
 * string when it reads the marker.
 */
function markerAttrs(node: Node): Record<string, am.MaterializeValue> {
    const attrs: Record<string, am.MaterializeValue> = {}
    for (const [key, value] of Object.entries(node.attrs)) {
        if ((AUTOMERGE_ATTRS as readonly string[]).includes(key)) continue
        attrs[key] = immutable(value === undefined ? null : value)
    }
    return attrs
}

/**
 * Every string in an attr value immutable, at any depth (a table cell's
 * `colwidth` is a list; an attr holding an object would be a map): a
 * string anywhere in a marker is replaced whole, never spliced.
 */
export function immutable(value: unknown): am.MaterializeValue {
    if (typeof value === 'string') return new am.ImmutableString(value)
    if (Array.isArray(value)) return value.map(immutable)
    if (value && typeof value === 'object' && !(value instanceof Uint8Array) && !(value instanceof Date) && !am.isImmutableString(value)) {
        return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, immutable(inner === undefined ? null : inner)]))
    }
    return value as am.MaterializeValue
}

/** The reverse: immutable strings as strings, at any depth. */
export function plain(value: unknown): any {
    if (am.isImmutableString(value)) return value.val
    if (Array.isArray(value)) return value.map(plain)
    if (value && typeof value === 'object' && !(value instanceof Uint8Array) && !(value instanceof Date)) {
        return Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, plain(inner)]))
    }
    return value
}

/** JSON with every object's keys sorted: a mark's value is the same string
 *  whatever order its attrs were set in. */
export function canonicalJSON(value: unknown): string {
    const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort) : v && typeof v === 'object'
        ? Object.fromEntries(Object.keys(v).sort().map((key) => [key, sort((v as any)[key])]))
        : v
    return JSON.stringify(sort(value))
}

/**
 * A mark's Automerge value: its attrs as JSON with the attrs' own keys
 * sorted (the same string whatever order they were set in), or `true` for
 * a mark without attrs. A value nested in an attr keeps its order: the
 * span mark's `attributes` are written in the order the author wrote them.
 */
export function markValue(mark: Mark): am.MarkValue {
    if (Object.keys(mark.type.spec.attrs ?? {}).length === 0) return true
    return JSON.stringify(Object.fromEntries(Object.keys(mark.attrs).sort().map((key) => [key, mark.attrs[key]])))
}

/**
 * A peer's mark value as attrs: `null` when it is not a JSON object (any
 * string can arrive from a peer). The caller keeps such a mark as an
 * unknown one rather than crash on it.
 */
export function parseMarkValue(value: am.MarkValue): Record<string, unknown> | null {
    if (typeof value !== 'string') return null
    try {
        const parsed = JSON.parse(value)
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch {
        return null
    }
}

/**
 * Inline nodes with content the adapter knows it loses: Automerge's model
 * has a marker where a node starts and none where it ends, so the text
 * after such a node in its paragraph is read back into it. Any other
 * inline node with content is refused when the adapter is made, rather
 * than lost silently.
 *
 * The live session (`sync-plugin.ts`) does not lose it: it holds such a
 * node as one embed with its text in an attr (`EMBEDDED_TEXT` in
 * `index-map.ts`). The published binding's path, which this adapter also
 * serves, does.
 */
export const KNOWN_LOSSY_INLINE = ['mathInline']

/**
 * The adapter for an editor's schema (one with `AutomergeSchema` in it):
 * every node a block, every mark a mark, by name, re-pointed at the
 * editor's own types.
 */
export function automergeAdapter(schema: Schema): SchemaAdapter {
    const nodes: Record<string, MappedNodeSpec> = {}
    schema.spec.nodes.forEach((name: string, spec: NodeSpec) => {
        const nodeType = schema.nodes[name]
        if (nodeType.isInline && !nodeType.isLeaf && !nodeType.isText && !KNOWN_LOSSY_INLINE.includes(name)) {
            throw new Error(`${name} is an inline node with content, which Automerge's rich text cannot hold (see KNOWN_LOSSY_INLINE)`)
        }
        if (name === 'doc' || name === 'text' || name === 'unknownLeaf') {
            nodes[name] = { ...spec }
        } else if (name === UNKNOWN_BLOCK) {
            nodes[name] = { ...spec, automerge: { unknownBlock: true } }
        } else {
            const type = schema.nodes[name]
            nodes[name] = {
                ...spec,
                automerge: {
                    block: name,
                    isEmbed: type.isInline && type.isLeaf,
                    attrParsers: {
                        fromProsemirror: markerAttrs,
                        // Never called by the binding (0.2.0): a marker's attrs
                        // are copied onto the node as they are.
                        fromAutomerge: (block) => block.attrs,
                    },
                },
            }
        }
    })
    const marks: Record<string, MappedMarkSpec> = {}
    schema.spec.marks.forEach((name: string, spec: MarkSpec) => {
        if (name === 'unknownMark') return
        const hasAttrs = Object.keys(schema.marks[name].spec.attrs ?? {}).length > 0
        marks[name] = {
            ...spec,
            automerge: {
                markName: name,
                parsers: {
                    fromProsemirror: markValue,
                    // The published binding's parsers cannot turn a mark into
                    // another type: a value that is not JSON gives the mark
                    // its defaults (`sync-plugin.ts` keeps it unknown instead).
                    fromAutomerge: (value: am.MarkValue) => {
                        if (!hasAttrs) return {}
                        const attrs = parseMarkValue(value)
                        if (!attrs) console.warn(`automerge-adapter: a ${name} mark whose value is not JSON; its attrs are lost`, value)
                        return attrs ?? {}
                    },
                },
            },
        }
    })
    const adapter = new SchemaAdapter({ nodes, marks })

    // The adapter built a schema of its own from the spec; the editor's
    // types are the ones its documents are made of.
    const nodeType = (name: string) => schema.nodes[name] ?? (() => { throw new Error(`the editor's schema has no node ${name}`) })()
    for (const mapping of adapter.nodeMappings) {
        mapping.content = nodeType(mapping.content.name)
        if (mapping.outer) mapping.outer = nodeType(mapping.outer.name)
    }
    for (const mapping of adapter.markMappings) mapping.prosemirrorMark = schema.marks[mapping.prosemirrorMark.name]
    adapter.unknownBlock = nodeType(UNKNOWN_BLOCK)
    adapter.unknownLeaf = nodeType('unknownLeaf')
    adapter.unknownMark = schema.marks.unknownMark
    adapter.schema = schema
    return adapter
}

/**
 * The transactions as the binding can read them: each attribute step
 * (`setNodeAttribute`, which the callout's kind and fold use) and node
 * mark step replayed as the `setNodeMarkup` it is equivalent to. The
 * binding (0.2.0) translates replace, replace-around and mark steps and
 * skips every other kind, so such a step changed the note and not the
 * CRDT, silently; a document attribute step has no equivalent and warns.
 */
const replayed = (step: unknown) => step instanceof AttrStep || step instanceof AddNodeMarkStep || step instanceof RemoveNodeMarkStep || step instanceof DocAttrStep

function withoutAttrSteps(transactions: readonly Transaction[]): readonly Transaction[] {
    if (!transactions.some((tr) => tr.steps.some(replayed))) return transactions
    return transactions.map((tr) => {
        if (!tr.steps.some(replayed)) return tr
        const replay = EditorState.create({ doc: tr.docs[0] ?? tr.doc }).tr
        for (const step of tr.steps) {
            const node = 'pos' in step ? replay.doc.nodeAt((step as any).pos) : null
            if (step instanceof AttrStep) {
                replay.setNodeMarkup(step.pos, undefined, { ...node!.attrs, [step.attr]: step.value })
            } else if (step instanceof AddNodeMarkStep) {
                replay.setNodeMarkup(step.pos, undefined, node!.attrs, step.mark.addToSet(node!.marks))
            } else if (step instanceof RemoveNodeMarkStep) {
                replay.setNodeMarkup(step.pos, undefined, node!.attrs, step.mark.removeFromSet(node!.marks))
            } else if (step instanceof DocAttrStep) {
                // The document's own node has no marker: nowhere to put it.
                console.warn('automerge-adapter: a document attribute step does not reach the CRDT', step.attr)
                replay.step(step)
            } else {
                replay.step(step)
            }
        }
        return replay
    })
}

/** The binding's sync plugin for an editor: the adapter made from the
 *  editor's schema once Tiptap has built it, attribute steps translated. */
export function automergeSync<T>(handle: DocHandle<T>, path: am.Prop[]): Extension {
    return Extension.create({
        name: 'automergeSync',
        addProseMirrorPlugins(): Plugin[] {
            const plugin = syncPlugin({ adapter: automergeAdapter(this.editor.schema), handle, path })
            const append = plugin.spec.appendTransaction!
            return [
                new PMPlugin({
                    ...plugin.spec,
                    appendTransaction: (transactions, oldState, newState) => append.call(plugin, withoutAttrSteps(transactions), oldState, newState),
                }),
            ]
        },
    })
}
