// SPDX-License-Identifier: AGPL-3.0-only
export { createCodeblock, codeblock, basicSetup, type CodeblockConfig, CodeblockFacet, unsavedIn, onUnsavedChange, writePending, setThemeEffect, setLanguageEffect, refreshTabsEffect, fileChangeBus, UNDERLYING_FS, settingsChangeBus, lineNumbersCompartment, foldGutterCompartment, toggleSvgPreviewEffect, currentFileField, regionField, openFileEffect, syncFromHost, numberedLines, persistFile, closeFile, onFileEvent, whenFileLoaded, type FileEvent, type FileVersions } from "./editor";
export { settingsField, updateSettingsEffect, InitialSettingsFacet, type EditorSettings } from "./panels/settings";
export { registerFileAction, showToolbarProgress, toolbarProgressEffect, type FileActionEntry, type ToolbarProgress } from "./panels/toolbar";
export { ToolbarCore, type ToolbarHost, type ToolbarTab, type ToolbarIntent, type CommandResult, type BrowseEntry, type SettingsEntry, type SearchResult, type FileResult, type HostCommand, type HostChoice, type VaultCommand, type FileActionEntry as ToolbarFileAction, getFileIcon, setiIconForPath, SEARCH_ICON, COG_ICON, FOLDER_ICON, FOLDER_OPEN_ICON, DEFAULT_FILE_ICON, COMMAND_ICON, isCommandResult, isBrowseEntry, isSettingsEntry, isFileResult } from "./panels/toolbar-core";
export { TabStrip, tabStripStyles, MEASURE_EVENT as TAB_STRIP_MEASURE_EVENT, type TabStripHost } from "./panels/tab-strip";
export { LspLog, type LspLogEntry, setRemoteLspProvider, type RemoteLspProvider, setLanguageServerStopDelay, languageServers, onLanguageServersChange, type LanguageServerState, type LspConnection, type ClientOptions } from "./utils/lsp";
export * from './lsps';
export { prefillTypescriptDefaults, getCachedLibFiles, getRequiredLibs, getLibFieldForTarget, type TypescriptDefaultsConfig } from './utils/typescript-defaults';
export { createAiExtension, reconfigureAi, aiCompartment } from './ai/extension';
export { lineRange, formatLineRange, type LineRange } from './utils/region';
/** CodeMirror's completion, for a host adding a completion source of its
 *  own to a code view (the markdown editor's settings file): the code
 *  block turns none on itself, and a host importing its own copy of
 *  `@codemirror/autocomplete` could load a second one. */
export { autocompletion } from '@codemirror/autocomplete';
/** Other people in the code (a host's live mode): their carets and
 *  selections, and the changes they suggest (collab.ts). */
export { collab, setPeerCarets, peerCaretsOf, charEdgeX, setCodeSuggestions, codeSuggestionsOf, type PeerCaret, type DrawnPeerCaret, type CodeSuggestion } from './collab';
