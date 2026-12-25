import { useEffect, useRef } from "react";
import {
  monaco,
  ensureMonacoSetup,
  currentMonacoTheme,
  detectLanguage,
} from "./monacoSetup";

export type CursorPos = { line: number; column: number };

type Props = {
  path: string;
  value: string;
  originalValue?: string;
  diffMode?: boolean;
  readOnly?: boolean;
  wordWrap?: boolean;
  minimap?: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
  onCursorChange?: (pos: CursorPos) => void;
};

export function MonacoEditor({
  path,
  value,
  originalValue = "",
  diffMode = false,
  readOnly = false,
  wordWrap = false,
  minimap = true,
  onChange,
  onSave,
  onCursorChange,
}: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const codeRef = useRef<monaco.editor.IStandaloneCodeEditor | null>(null);
  const diffRef = useRef<monaco.editor.IStandaloneDiffEditor | null>(null);
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSave);
  const onCursorRef = useRef(onCursorChange);
  const syncingRef = useRef(false);

  onChangeRef.current = onChange;
  onSaveRef.current = onSave;
  onCursorRef.current = onCursorChange;

  useEffect(() => {
    ensureMonacoSetup();
    const applyTheme = () => {
      monaco.editor.setTheme(currentMonacoTheme());
    };
    applyTheme();

    const obs = new MutationObserver(applyTheme);
    obs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["data-theme"],
    });
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    mq?.addEventListener?.("change", applyTheme);
    return () => {
      obs.disconnect();
      mq?.removeEventListener?.("change", applyTheme);
    };
  }, []);

  useEffect(() => {
    ensureMonacoSetup();
    const host = hostRef.current;
    if (!host) return;

    const language = detectLanguage(path);
    const theme = currentMonacoTheme();
    const commonOpts: monaco.editor.IStandaloneEditorConstructionOptions = {
      theme,
      automaticLayout: true,
      fontSize: 13,
      lineHeight: 21,
      fontFamily:
        '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, "Courier New", monospace',
      fontLigatures: true,
      tabSize: 2,
      insertSpaces: true,
      minimap: { enabled: minimap },
      wordWrap: wordWrap ? "on" : "off",
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: "smooth",
      renderWhitespace: "selection",
      padding: { top: 10, bottom: 16 },
      readOnly,
    };

    const disposables: monaco.IDisposable[] = [];

    if (diffMode) {
      const diffEditor = monaco.editor.createDiffEditor(host, {
        ...commonOpts,
        renderSideBySide: true,
        originalEditable: false,
        ignoreTrimWhitespace: false,
      });
      const origModel = monaco.editor.createModel(originalValue, language);
      const modModel = monaco.editor.createModel(value, language);
      diffEditor.setModel({ original: origModel, modified: modModel });
      diffRef.current = diffEditor;

      const modEditor = diffEditor.getModifiedEditor();
      modEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        onSaveRef.current();
      });
      disposables.push(
        modModel.onDidChangeContent(() => {
          if (syncingRef.current) return;
          onChangeRef.current(modModel.getValue());
        }),
        modEditor.onDidChangeCursorPosition((e) => {
          onCursorRef.current?.({
            line: e.position.lineNumber,
            column: e.position.column,
          });
        }),
      );

      return () => {
        disposables.forEach((d) => d.dispose());
        diffEditor.setModel(null);
        origModel.dispose();
        modModel.dispose();
        diffEditor.dispose();
        diffRef.current = null;
      };
    }

    const model = monaco.editor.createModel(value, language);
    const editor = monaco.editor.create(host, {
      ...commonOpts,
      model,
    });
    codeRef.current = editor;

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      onSaveRef.current();
    });

    disposables.push(
      model.onDidChangeContent(() => {
        if (syncingRef.current) return;
        onChangeRef.current(model.getValue());
      }),
      editor.onDidChangeCursorPosition((e) => {
        onCursorRef.current?.({
          line: e.position.lineNumber,
          column: e.position.column,
        });
      }),
    );

    return () => {
      disposables.forEach((d) => d.dispose());
      editor.dispose();
      model.dispose();
      codeRef.current = null;
    };
    // Recreate editor instance when switching file path or toggling diffMode
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path, diffMode]);

  useEffect(() => {
    if (diffMode) {
      const diffEditor = diffRef.current;
      const model = diffEditor?.getModel();
      if (model) {
        if (model.modified.getValue() !== value) {
          syncingRef.current = true;
          model.modified.setValue(value);
          syncingRef.current = false;
        }
        if (model.original.getValue() !== originalValue) {
          model.original.setValue(originalValue);
        }
      }
    } else {
      const editor = codeRef.current;
      const model = editor?.getModel();
      if (model && model.getValue() !== value) {
        syncingRef.current = true;
        model.setValue(value);
        syncingRef.current = false;
      }
    }
  }, [value, originalValue, diffMode]);

  useEffect(() => {
    const opts = {
      readOnly,
      wordWrap: (wordWrap ? "on" : "off") as "on" | "off",
      minimap: { enabled: minimap },
    };
    codeRef.current?.updateOptions(opts);
    diffRef.current?.getModifiedEditor().updateOptions(opts);
    diffRef.current?.getOriginalEditor().updateOptions({
      wordWrap: opts.wordWrap,
      minimap: { enabled: false },
    });
  }, [readOnly, wordWrap, minimap]);

  return <div ref={hostRef} className="ideMonacoHost" />;
}
