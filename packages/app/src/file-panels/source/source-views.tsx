// Native renders the source viewer and editor directly. On web, `source-views.web.tsx` loads
// CodeMirror, Vim and the find bar the first time a file shows its source instead of at startup.
export { FileEditorView } from "./editor/view";
export { FileSourceView } from "./readonly/view";
