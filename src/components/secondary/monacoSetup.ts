// Loads Monaco from the app's own bundle instead of the CDN that
// @monaco-editor/react uses by default, and wires up its web workers through
// Vite. Import this module before rendering <MonacoEditor>.
import * as monaco from "monaco-editor";
import { loader } from "@monaco-editor/react";
import EditorWorker from "monaco-editor/editor/editor.worker?worker";
import TsWorker from "monaco-editor/language/typescript/ts.worker?worker";

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === "typescript" || label === "javascript") {
      return new TsWorker();
    }
    return new EditorWorker();
  },
};

// Monaco 0.55 moved `languages.typescript` to a top-level `typescript`
// namespace. Its CDN build keeps the old name as an alias, and the editor
// code uses it, so keep it here too.
const languages = monaco.languages as Record<string, unknown>;
if (!(languages.typescript as any)?.typescriptDefaults) {
  languages.typescript = monaco.typescript;
}

loader.config({ monaco });
