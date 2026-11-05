// SPDX-License-Identifier: AGPL-3.0-only
import { TaskItem } from '@tiptap/extension-task-item';
import { taskListRules } from './lists';

/**
 * Extended TaskItem extension with configurable input regex rules.
 */
export interface ExtendedTaskItemOptions {
    nested: boolean;
    inputRegex?: RegExp;
}

export const ExtendedTaskItem = TaskItem.extend<ExtendedTaskItemOptions>({
    addOptions() {
        return {
            ...this.parent?.(),
            nested: true,
            // Match `- [ ] ` or `- [x] ` — the trailing space is REQUIRED so
            // the rule fires on the space (consuming the whole `- [ ] `
            // marker) rather than on `]` (which would leave the space as a
            // leading character in the task's text).
            inputRegex: /^\s*[-+*]\s\[( |x|X)\]\s$/,
        };
    },

    addInputRules() {
        // `- [ ] ` wraps a paragraph in a task list, or makes the list item
        // it is typed in a task (as `[ ] ` alone does in an item): lists.ts.
        return taskListRules(this.options.inputRegex!);
    },

    addNodeView() {
        return ({ node, getPos, editor }) => {
            const listItem = document.createElement('li');
            listItem.setAttribute('data-type', 'taskItem');
            listItem.setAttribute('data-checked', node.attrs.checked);

            const checkboxWrapper = document.createElement('label');
            checkboxWrapper.contentEditable = 'false';

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.checked = node.attrs.checked;

            // Add click handler to the checkbox
            checkbox.addEventListener('change', () => {
                // A note that takes no edits (a reader's, a live note not
                // ready yet) keeps its box as the document says.
                if (!editor.isEditable) {
                    checkbox.checked = !checkbox.checked;
                    return;
                }
                const pos = getPos();
                const current = typeof pos === 'number' ? editor.state.doc.nodeAt(pos) : null;
                if (typeof pos === 'number' && current) {
                    const { tr } = editor.state;
                    // The item's attributes as they are now, not as the
                    // node view was made with.
                    tr.setNodeMarkup(pos, undefined, {
                        ...current.attrs,
                        checked: checkbox.checked
                    });
                    editor.view.dispatch(tr);
                }
            });

            const content = document.createElement('div');
            content.style.display = 'inline';

            checkboxWrapper.appendChild(checkbox);
            listItem.appendChild(checkboxWrapper);
            listItem.appendChild(content);

            return {
                dom: listItem,
                contentDOM: content,
                update: (updatedNode) => {
                    if (updatedNode.type !== this.type) {
                        return false;
                    }

                    // Update checkbox state when node is updated
                    checkbox.checked = updatedNode.attrs.checked;
                    listItem.setAttribute('data-checked', updatedNode.attrs.checked);
                    return true;
                }
            };
        };
    },
});
