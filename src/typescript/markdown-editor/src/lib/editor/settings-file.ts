// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A settings file opened as code: completion, checking and hover from its
 * schema, through `@joinezco/codemirror-json-schema` (its YAML or JSON mode, loaded
 * only when such a file is opened: the editor's own files are read with
 * the schema in mind, nothing else is).
 *
 * The fork's bundles give the language its completion source as language
 * data, which only CodeMirror's `autocompletion()` asks for; the code
 * block turns none on (a fence in a note pops nothing up while typed in),
 * so the settings file brings its own, or completion never opens.
 *
 * No lint gutter: the file is short, a wrong value is underlined, and its
 * underline's hover says what is wrong. A gutter would stand empty beside
 * every settings file.
 */
import type { Extension } from '@codemirror/state'
import type { Schema } from '@joinezco/config'
import { autocompletion } from '@joinezco/codeblock'

export async function settingsFileExtensions(path: string, schema: Schema): Promise<Extension[]> {
    if (/\.ya?ml$/i.test(path)) {
        const { yamlSchema } = await import('@joinezco/codemirror-json-schema/yaml')
        return [yamlSchema(schema as never), autocompletion()]
    }
    if (/\.json$/i.test(path)) {
        const { jsonSchema } = await import('@joinezco/codemirror-json-schema')
        return [jsonSchema(schema as never), autocompletion()]
    }
    return []
}
