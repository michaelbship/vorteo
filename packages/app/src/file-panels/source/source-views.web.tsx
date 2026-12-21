import { lazyPanelBody } from "@/panels/lazy-body";
import { FilePanelLoading } from "../loading";

// CodeMirror, Vim and the find bar load the first time a file shows its source, not at startup.
export const FileEditorView = lazyPanelBody({
  load: () => import("./editor/view").then((module) => module.FileEditorView),
  // `SourceEditor` shows Loading until the editor is ready.
  fallback: null,
});
export const FileSourceView = lazyPanelBody({
  load: () => import("./readonly/view").then((module) => module.FileSourceView),
  fallback: <FilePanelLoading />,
});
