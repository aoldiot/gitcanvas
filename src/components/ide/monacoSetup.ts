import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/editor/editor.worker.js?worker";
import jsonWorker from "monaco-editor/language/json/json.worker.js?worker";
import cssWorker from "monaco-editor/language/css/css.worker.js?worker";
import htmlWorker from "monaco-editor/language/html/html.worker.js?worker";
import tsWorker from "monaco-editor/language/typescript/ts.worker.js?worker";

let initialized = false;

export function ensureMonacoSetup() {
  if (initialized) return;
  initialized = true;

  (self as unknown as { MonacoEnvironment: monaco.Environment }).MonacoEnvironment = {
    getWorker(_moduleId: string, label: string) {
      if (label === "json") return new jsonWorker();
      if (label === "css" || label === "scss" || label === "less") return new cssWorker();
      if (label === "html" || label === "handlebars" || label === "razor") return new htmlWorker();
      if (label === "typescript" || label === "javascript") return new tsWorker();
      return new editorWorker();
    },
  };

  const tsLang =
    (monaco as unknown as { typescript?: { typescriptDefaults?: { setDiagnosticsOptions: (o: object) => void }; javascriptDefaults?: { setDiagnosticsOptions: (o: object) => void } } }).typescript ??
    (monaco.languages as unknown as { typescript?: { typescriptDefaults?: { setDiagnosticsOptions: (o: object) => void }; javascriptDefaults?: { setDiagnosticsOptions: (o: object) => void } } }).typescript;
  tsLang?.typescriptDefaults?.setDiagnosticsOptions({
    noSemanticValidation: true,
    noSyntaxValidation: false,
  });
  tsLang?.javascriptDefaults?.setDiagnosticsOptions({
    noSemanticValidation: true,
    noSyntaxValidation: false,
  });

  monaco.editor.defineTheme("gitcanvas-light", {
    base: "vs",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#ffffff",
      "editorGutter.background": "#fafbfc",
      "editorLineNumber.foreground": "#9ca3af",
      "editorLineNumber.activeForeground": "#232530",
      "editor.lineHighlightBackground": "#f3f4f8",
      "editor.selectionBackground": "#6652cd28",
      "editorWidget.background": "#ffffff",
      "editorWidget.border": "#dedfe7",
    },
  });

  monaco.editor.defineTheme("gitcanvas-dark", {
    base: "vs-dark",
    inherit: true,
    rules: [],
    colors: {
      "editor.background": "#18191f",
      "editorGutter.background": "#141519",
      "editorLineNumber.foreground": "#6c7080",
      "editorLineNumber.activeForeground": "#f3f3f8",
      "editor.lineHighlightBackground": "#23242b",
      "editor.selectionBackground": "#8b7aff33",
      "editorWidget.background": "#1c1d22",
      "editorWidget.border": "#303138",
    },
  });
}

export function isDarkTheme(): boolean {
  const attr = document.documentElement.dataset.theme;
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

export function currentMonacoTheme(): string {
  return isDarkTheme() ? "gitcanvas-dark" : "gitcanvas-light";
}

const EXT_LANGUAGE_MAP: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  json: "json",
  jsonc: "json",
  css: "css",
  scss: "scss",
  less: "less",
  html: "html",
  htm: "html",
  vue: "html",
  svelte: "html",
  xml: "xml",
  svg: "xml",
  md: "markdown",
  markdown: "markdown",
  rs: "rust",
  java: "java",
  kt: "kotlin",
  kts: "kotlin",
  go: "go",
  py: "python",
  rb: "ruby",
  php: "php",
  c: "c",
  h: "c",
  cpp: "cpp",
  cc: "cpp",
  cxx: "cpp",
  hpp: "cpp",
  cs: "csharp",
  swift: "swift",
  sql: "sql",
  yaml: "yaml",
  yml: "yaml",
  toml: "ini",
  ini: "ini",
  conf: "ini",
  env: "ini",
  properties: "ini",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  fish: "shell",
  ps1: "powershell",
  bat: "bat",
  cmd: "bat",
  graphql: "graphql",
  gql: "graphql",
  lua: "lua",
  r: "r",
  dart: "dart",
  scala: "scala",
  dockerfile: "dockerfile",
};

export function detectLanguage(filePath: string): string {
  const base = filePath.split("/").pop()?.toLowerCase() ?? "";
  if (base === "dockerfile" || base.startsWith("dockerfile.")) return "dockerfile";
  if (base === "makefile" || base === "gnumakefile") return "shell";
  if (base.startsWith(".env")) return "ini";
  const dot = base.lastIndexOf(".");
  if (dot < 0) return "plaintext";
  const ext = base.slice(dot + 1);
  return EXT_LANGUAGE_MAP[ext] ?? "plaintext";
}

export { monaco };
