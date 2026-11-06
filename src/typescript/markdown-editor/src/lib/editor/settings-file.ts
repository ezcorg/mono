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
import { showPanel, type Panel } from '@codemirror/view'
import type { Schema } from '@joinezco/config'
import { autocompletion } from '@joinezco/codeblock'
import { normalizePath } from '@joinezco/storage'
import { brokenLine, type SettingsStorage } from './settings'

export async function settingsFileExtensions(path: string, schema: Schema, settings?: SettingsStorage): Promise<Extension[]> {
    const trouble = settings ? [troublePanel(path, settings)] : []
    if (/\.ya?ml$/i.test(path)) {
        const { yamlSchema } = await import('@joinezco/codemirror-json-schema/yaml')
        return [yamlSchema(schema as never), autocompletion(), ...trouble]
    }
    if (/\.json$/i.test(path)) {
        const { jsonSchema } = await import('@joinezco/codemirror-json-schema')
        return [jsonSchema(schema as never), autocompletion(), ...trouble]
    }
    return trouble
}

/**
 * The file's own window says when it does not parse (as last saved: the
 * settings read it so), with its repair: a line over the code, there only
 * while it is so. The line is made once and its words patched (nothing
 * flashes); while the file reads, the line is an empty box of no height
 * (`hidden`), so the code does not move when it comes.
 */
function troublePanel(path: string, settings: SettingsStorage): Extension {
    const mine = normalizePath(path)
    const unread = () => settings.config?.problems().find((p) => p.message.includes('could not be read') && normalizePath(settings.file(p.scope) ?? '') === mine) ?? null
    return showPanel.of((): Panel => {
        const dom = document.createElement('div')
        dom.className = 'ezco-mde-settings-trouble'
        const text = document.createElement('span')
        text.className = 'ezco-mde-settings-trouble-text'
        const repair = document.createElement('button')
        repair.type = 'button'
        repair.textContent = 'Repair'
        repair.title = 'Take out what does not parse, keeping every value read; the file as it is goes to a .bak beside it'
        dom.append(text, repair)
        let scope: ReturnType<typeof unread> = null
        repair.addEventListener('mousedown', (event) => event.preventDefault())
        repair.addEventListener('click', () => {
            if (scope) void settings.repair(scope.scope)
        })
        const draw = () => {
            scope = unread()
            dom.hidden = !scope
            const words = scope ? `Not read: ${brokenLine(scope.message).replace(/^.*? could not be read: /, '')}. The settings keep the values last read.` : ''
            if (text.textContent !== words) text.textContent = words
        }
        draw()
        const unsubscribe = settings.subscribe(draw)
        return { dom, top: true, destroy: unsubscribe }
    })
}
