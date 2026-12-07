import { configDefaults, defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  // Pre-bundle the app's dependencies up front. Vite's automatic scan crawls
  // every test file and fails on a few stale imports, and without this it
  // discovers these mid-run and reloads the test page, killing the run on a
  // cold cache (as in CI).
  optimizeDeps: {
    include: [
      "@emotion/react",
      "octokit",
      "file-saver",
      "mathjs",
      "three",
      "@react-three/fiber",
      "@react-three/drei",
      "three/addons/lines/Line2.js",
      "three/addons/lines/LineMaterial.js",
      "three/examples/jsm/lines/LineGeometry.js",
      "comlink",
      "replicad-threejs-helper",
      "replicad",
      "replicad-opencascadejs",
      "uuid",
      "pako",
      "replicad-shrink-wrap",
      "replicad-decorate",
      "pdfjs-dist/legacy/build/pdf.mjs",
      "three/examples/jsm/loaders/GLTFLoader.js",
      "three/examples/jsm/loaders/DRACOLoader.js",
      "three/examples/jsm/libs/meshopt_decoder.module.js",
      "three/examples/jsm/exporters/GLTFExporter.js",
      "workerpool",
      // What the component tests (tests/*.test.jsx) load on top of those
      "@monaco-editor/react",
      "@react-three/drei",
      "@react-three/fiber",
      "@testing-library/react",
      "react-dom",
      "react-dom/client",
      "react-markdown",
      "react-query",
      "react-router-dom",
      "react-select/creatable",
      "rehype-raw",
    ],
  },
  test: {
    // bridge/ holds Node-only tests for the local agent bridge; they run
    // with vitest.bridge.config.mjs instead of in the browser.
    exclude: [...configDefaults.exclude, "bridge/**"],
    globals: true,
    browser: {
      enabled: true,
      //headless: true,
      provider: "playwright",
      // https://vitest.dev/guide/browser/playwright
      instances: [{ browser: "chromium" }],
    },
  },
});
