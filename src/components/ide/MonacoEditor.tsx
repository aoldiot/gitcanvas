import { useEffect, useRef, useState } from "react";
import {
  monaco,
  ensureMonacoSetup,
  currentMonacoTheme,
  detectLanguage,
} from "./monacoSetup";

export type CursorPos = { line: number; column: number };

export type BlameLine = {
  line: number;
  oid: string;
  author: string;
  authorTime: number;
  summary: string;
};

type Props = {
  path: string;
  value: string;
  initialLine?: number;
  onStats?: (value: string) => void;
  originalValue?: string;
  diffMode?: boolean;
  diffSideBySide?: boolean;
  readOnly?: boolean;
  wordWrap?: boolean;
  minimap?: boolean;
  showBlame?: boolean;
  blameLines?: BlameLine[];
  blameLoading?: boolean;
  onChange: (value: string) => void;
  onSave: () => void;
  onCursorChange?: (pos: CursorPos) => void;
};

const LINE_HEIGHT = 21;
const TOP_PADDING = 10;

function formatBlameDate(unixSec: number): string {
  if (!unixSec) return "";
  const now = new Date();
  const dt = new Date(unixSec * 1000);
  const startToday = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const startTarget = new Date(
    dt.getFullYear(),
    dt.getMonth(),
    dt.getDate(),
  ).getTime();
  const diffDays = Math.round((startToday - startTarget) / 86400000);
  if (diffDays <= 0) return "今天";
  if (diffDays === 1) return "昨天";
  if (diffDays < 30) return `${diffDays}天前`;
  const m = String(dt.getMonth() + 1).padStart(2, "0");
  const d = String(dt.getDate()).padStart(2, "0");
  if (dt.getFullYear() === now.getFullYear()) return `${m}-${d}`;
  return `${dt.getFullYear()}/${m}`;
}

function blameHue(oid: string): number {
  if (!oid) return 215;
  let h = 0;
  for (let i = 0; i < Math.min(8, oid.length); i++) {
    h = (h * 31 + oid.charCodeAt(i)) % 360;
  }
  return h;
}

export function MonacoEditor({
  path,
  value,
  initialLine,
  onStats,
  originalValue = "",
  diffMode = false,
  diffSideBySide = true,
  readOnly = false,
  wordWrap = false,
  minimap = true,
  showBlame = false,
  blameLines = [],
  blameLoading = false,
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

  const [scrollTop, setScrollTop] = useState(0);
  const [activeLine, setActiveLine] = useState(1);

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

    setScrollTop(0);
    setActiveLine(1);

    const language = detectLanguage(path);
    const theme = currentMonacoTheme();
    const commonOpts: monaco.editor.IStandaloneEditorConstructionOptions = {
      theme,
      automaticLayout: true,
      fontSize: 13,
      lineHeight: LINE_HEIGHT,
      fontFamily:
        '"JetBrains Mono", "SF Mono", Menlo, Monaco, Consolas, "Courier New", monospace',
      fontLigatures: true,
      tabSize: 2,
      insertSpaces: true,
      glyphMargin: false,
      lineNumbersMinChars: 3,
      minimap: { enabled: minimap },
      wordWrap: wordWrap ? "on" : "off",
      scrollBeyondLastLine: false,
      smoothScrolling: true,
      cursorBlinking: "smooth",
      renderWhitespace: "selection",
      padding: { top: TOP_PADDING, bottom: 16 },
      readOnly,
    };

    const disposables: monaco.IDisposable[] = [];

    if (diffMode) {
      const diffEditor = monaco.editor.createDiffEditor(host, {
        ...commonOpts,
        renderSideBySide: diffSideBySide,
        originalEditable: false,
        ignoreTrimWhitespace: false,
      });
      const origModel = monaco.editor.createModel(originalValue, language);
      const modModel = monaco.editor.createModel(value, language);
      diffEditor.setModel({ original: origModel, modified: modModel });
      diffRef.current = diffEditor;

      const modEditor = diffEditor.getModifiedEditor();
      if (onStats) {
        disposables.push(diffEditor.onDidUpdateDiff(() => {
          let added = 0, removed = 0;
          for (const h of diffEditor.getLineChanges() ?? []) {
            if (h.modifiedEndLineNumber) added += h.modifiedEndLineNumber - h.modifiedStartLineNumber + 1;
            if (h.originalEndLineNumber) removed += h.originalEndLineNumber - h.originalStartLineNumber + 1;
          }
          onStats(`+${added} −${removed}`);
        }));
      }
      if (initialLine) {
        const lineNumber = Math.min(initialLine, modModel.getLineCount());
        modEditor.setPosition({ lineNumber, column: 1 });
        modEditor.revealLineInCenter(lineNumber);
        modEditor.focus();
      }
      modEditor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
        onSaveRef.current();
      });
      disposables.push(
        modModel.onDidChangeContent(() => {
          if (syncingRef.current) return;
          onChangeRef.current(modModel.getValue());
        }),
        modEditor.onDidChangeCursorPosition((e) => {
          setActiveLine(e.position.lineNumber);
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
        setActiveLine(e.position.lineNumber);
        onCursorRef.current?.({
          line: e.position.lineNumber,
          column: e.position.column,
        });
      }),
      editor.onDidScrollChange((e) => {
        setScrollTop(e.scrollTop);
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
    diffRef.current?.updateOptions({ renderSideBySide: diffSideBySide });
    diffRef.current?.getModifiedEditor().updateOptions(opts);
    diffRef.current?.getOriginalEditor().updateOptions({
      wordWrap: opts.wordWrap,
      minimap: { enabled: false },
    });
  }, [readOnly, wordWrap, minimap, diffSideBySide]);

  const activeOid = blameLines[activeLine - 1]?.oid ?? "";

  return (
    <div className="ideMonacoShell">
      {showBlame && !diffMode && (
        <div
          className="ideBlameGutter"
          onWheel={(e) => {
            if (codeRef.current) {
              codeRef.current.setScrollTop(
                codeRef.current.getScrollTop() + e.deltaY,
              );
            }
          }}
        >
          {blameLoading && blameLines.length === 0 ? (
            <div className="ideBlameLoading">追溯中…</div>
          ) : blameLines.length === 0 ? (
            <div className="ideBlameLoading">无提交记录</div>
          ) : (
            <div
              className="ideBlameTrack"
              style={{
                transform: `translateY(${TOP_PADDING - scrollTop}px)`,
              }}
            >
              {blameLines.map((b) => {
                const isCurLine = b.line === activeLine;
                const isSameCommit = !!activeOid && b.oid === activeOid;
                const hue = blameHue(b.oid);
                const dateStr = formatBlameDate(b.authorTime);
                const tip = b.oid
                  ? `${b.oid.slice(0, 8)} · ${b.author} · ${new Date(
                      b.authorTime * 1000,
                    ).toLocaleString()}\n${b.summary}`
                  : "工作区未提交的更改";
                return (
                  <div
                    key={b.line}
                    className={
                      "ideBlameRow" +
                      (isCurLine
                        ? " activeLine"
                        : isSameCommit
                          ? " sameCommit"
                          : "")
                    }
                    style={{
                      height: LINE_HEIGHT,
                      ["--bh" as string]: String(hue),
                    }}
                    title={tip}
                    onClick={() => {
                      codeRef.current?.revealLineInCenter(b.line);
                      codeRef.current?.setPosition({
                        lineNumber: b.line,
                        column: 1,
                      });
                      codeRef.current?.focus();
                    }}
                  >
                    <span className="ideBlameDate">{dateStr}</span>
                    <span className="ideBlameAuthor">{b.author}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      <div ref={hostRef} className="ideMonacoHost" />
    </div>
  );
}
