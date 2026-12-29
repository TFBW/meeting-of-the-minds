// The parts of the CodeMirror text editor that the page uses.
export { basicSetup } from 'codemirror';
export { EditorView, keymap } from '@codemirror/view';
export { EditorState, ChangeSet } from '@codemirror/state';
export { indentWithTab } from '@codemirror/commands';
export { autocompletion } from '@codemirror/autocomplete';
export { StreamLanguage, HighlightStyle, syntaxHighlighting } from '@codemirror/language';
export { stex } from '@codemirror/legacy-modes/mode/stex';
export { markdown } from '@codemirror/lang-markdown';
export { tags } from '@lezer/highlight';
export { diff } from '@codemirror/merge';
export { xml } from '@codemirror/legacy-modes/mode/xml';
