// SPDX-License-Identifier: AGPL-3.0-only
// Main library entry point
export * from './editor/index';
export type { MarkdownEditor, MarkdownEditorOptions } from './editor/index';
export { ContextMenu } from './editor/ui/context-menu';
export { createAppMenu, THEME_CHOICES, type AppMenu, type AppMenuOptions, type ThemeChoice } from './editor/ui/app-menu';
export { applyBorders, bordersOf, followBorders, storedBorders, BORDERS_CHOICES, type BordersChoice, type FollowBordersOptions } from './editor/ui/borders';
export { BORDERS_ATTRIBUTE } from './editor/styles';
export type {
    ContextMenuItem,
    ContextMenuOptions,
    ContextMenuCloseReason,
} from './editor/ui/context-menu';
export { PROSE_ACTIONS, completeText, type ChatMessage, type CompletionEvent, type CompletionRequest, type Inference, type ProseAction, type ProseContext } from './editor/inference';
export * from './workspace/index';
