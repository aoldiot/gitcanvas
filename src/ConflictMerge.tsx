import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  ChevronsLeft,
  ChevronsRight,
  Code2,
  FileCode2,
  Folder,
  GitMerge,
  Layers,
  Loader2,
  X,
} from "lucide-react";

export type ConflictFile = {
  path: string;
  ours: string;
  base: string;
  theirs: string;
  merged: string;
  choose_side: boolean;
  ours_status: string;
  theirs_status: string;
};

export type ConflictRequest = {
  path: string;
  source: string;
  target: string;
  from: string;
  to: string;
  id?: string;
  action?: "pick" | "revert" | "restore";
};

type Segment =
  | { kind: "common"; text: string }
  | { kind: "conflict"; ours: string; theirs: string; raw: string };

function parseSegments(merged: string): Segment[] {
  const lines = merged.split("\n");
  const segs: Segment[] = [];
  let common: string[] = [];
  let i = 0;
  const flushCommon = () => {
    if (common.length) {
      segs.push({ kind: "common", text: common.join("\n") });
      common = [];
    }
  };
  while (i < lines.length) {
    if (lines[i].startsWith("<<<<<<<")) {
      flushCommon();
      const start = i;
      i++;
      const ours: string[] = [];
      while (i < lines.length && !lines[i].startsWith("=======")) {
        ours.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].startsWith("=======")) i++;
      const theirs: string[] = [];
      while (i < lines.length && !lines[i].startsWith(">>>>>>>")) {
        theirs.push(lines[i]);
        i++;
      }
      if (i < lines.length && lines[i].startsWith(">>>>>>>")) i++;
      segs.push({
        kind: "conflict",
        ours: ours.join("\n"),
        theirs: theirs.join("\n"),
        raw: lines.slice(start, i).join("\n"),
      });
    } else {
      common.push(lines[i]);
      i++;
    }
  }
  flushCommon();
  return segs;
}

function countConflicts(text: string) {
  return parseSegments(text).filter((s) => s.kind === "conflict").length;
}

function replaceAllConflicts(
  text: string,
  pick: "ours" | "theirs" | "both",
): string {
  return parseSegments(text)
    .map((s) => {
      if (s.kind === "common") return s.text;
      if (pick === "ours") return s.ours;
      if (pick === "theirs") return s.theirs;
      return [s.ours, s.theirs].filter(Boolean).join("\n");
    })
    .join("\n");
}

function replaceOneConflict(
  text: string,
  conflictIndex: number,
  pick: "ours" | "theirs" | "both" | "empty",
): string {
  let seen = 0;
  return parseSegments(text)
    .map((s) => {
      if (s.kind === "common") return s.text;
      if (seen++ !== conflictIndex) return s.raw;
      if (pick === "ours") return s.ours;
      if (pick === "theirs") return s.theirs;
      if (pick === "empty") return "";
      return [s.ours, s.theirs].filter(Boolean).join("\n");
    })
    .join("\n");
}

function splitPath(full: string) {
  const idx = full.lastIndexOf("/");
  if (idx < 0) return { name: full, dir: "" };
  return { name: full.slice(idx + 1), dir: full.slice(0, idx) };
}

export function ConflictMerge({
  request,
  close,
  done,
}: {
  request: ConflictRequest;
  close: () => void;
  done: (message: string) => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [files, setFiles] = useState<ConflictFile[]>([]);
  const [sides, setSides] = useState(new Map<string, "ours" | "theirs">());
  const [results, setResults] = useState<Record<string, string>>({});
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [draft, setDraft] = useState("");
  const [rawEdit, setRawEdit] = useState(false);
  const [groupByDir, setGroupByDir] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const conflictRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [jumpIdx, setJumpIdx] = useState(0);

  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    let live = true;
    invoke<ConflictFile[]>("conflict_files", { request })
      .then((list) => {
        if (!live) return;
        setFiles(list);
        const init: Record<string, string> = Object.create(null);
        for (const f of list) init[f.path] = f.merged;
        setResults(init);
      })
      .catch((e) => {
        if (live) setError(String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
      el.close();
    };
  }, []);

  const editingFile = editingIdx !== null ? files[editingIdx] : null;
  const draftSegments = useMemo(
    () => (editingFile ? parseSegments(draft) : []),
    [editingFile, draft],
  );
  const draftConflicts = useMemo(
    () => draftSegments.filter((s) => s.kind === "conflict").length,
    [draftSegments],
  );

  function remaining(file: ConflictFile) {
    if (file.choose_side) return sides.has(file.path) ? 0 : 1;
    return countConflicts(results[file.path] ?? file.merged);
  }
  const resolvedCount = files.filter(f => !remaining(f)).length;
  const allResolved = files.length > 0 && resolvedCount === files.length;

  function openMergeEditor(idx: number) {
    const f = files[idx];
    if (!f || f.choose_side) return;
    setSelectedIdx(idx);
    setEditingIdx(idx);
    setDraft(results[f.path] ?? f.merged);
    setRawEdit(false);
    setJumpIdx(0);
    conflictRefs.current = [];
  }

  function acceptSideInList(idx: number, side: "ours" | "theirs") {
    const f = files[idx];
    if (!f) return;
    if (f.choose_side) setSides(old => new Map(old).set(f.path, side));
    setResults((old) => ({
      ...old,
      [f.path]: side === "ours" ? f.ours : f.theirs,
    }));
  }

  function applyEditorAndBack() {
    if (!editingFile) return;
    setResults((old) => ({ ...old, [editingFile.path]: draft }));
    setEditingIdx(null);
  }

  function jumpToConflict(delta: number) {
    if (draftConflicts === 0) return;
    const next = (jumpIdx + delta + draftConflicts) % draftConflicts;
    setJumpIdx(next);
    conflictRefs.current[next]?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }

  async function commitResolved() {
    if (busy || !allResolved) return;
    setBusy(true);
    setError("");
    try {
      await invoke("resolve_and_apply", {
        request,
        resolutions: files.map((f) => ({
          path: f.path,
          side: sides.get(f.path),
          content: results[f.path] ?? f.merged,
        })),
      });
      close();
      done(`冲突已解决并提交到 ${request.target} · 未推送`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  // Group files by directory if checkbox enabled
  const grouped = useMemo(() => {
    const map = new Map<string, Array<{ file: ConflictFile; idx: number }>>();
    files.forEach((file, idx) => {
      const dir = splitPath(file.path).dir || "(根目录)";
      const list = map.get(dir) ?? [];
      list.push({ file, idx });
      map.set(dir, list);
    });
    return [...map.entries()];
  }, [files]);

  let conflictCursor = 0;

  return (
    <dialog
      ref={modal}
      className={editingFile ? "conflictDialog editorStage" : "conflictDialog listStage"}
      onCancel={(e) => {
        e.preventDefault();
        if (busy) return;
        if (editingFile) setEditingIdx(null);
        else close();
      }}
    >
      {!editingFile ? (
        /* ==================== STAGE 1: IDEA 冲突文件列表 ==================== */
        <>
          <div className="ideaListHeader">
            <h3>
              冲突
              <i />
              <button disabled={busy} title="关闭" onClick={close}>
                <X />
              </button>
            </h3>
            <p className="ideaListSub">
              {request.id
                ? `将提交 ${request.id.slice(0, 7)}（${request.source}）应用到分支 ${request.target}`
                : `将分支 ${request.source} 合并到分支 ${request.target}`}
            </p>
          </div>

          {error && (
            <p className="conflictError" role="alert">
              <AlertTriangle size={14} /> {error}
            </p>
          )}

          {loading ? (
            <div className="conflictEmpty">
              <Loader2 size={20} className="spin" />
              <span>正在分析冲突文件…</span>
            </div>
          ) : (
            <div className="ideaListBody">
              <div className="ideaTableWrap">
                <div className="ideaTableHead">
                  <span>名称</span>
                  <span>您的更改 ({request.target})</span>
                  <span>他人的更改 ({request.source})</span>
                  <span>状态</span>
                </div>
                <div className="ideaTableRows">
                  {groupByDir
                    ? grouped.map(([dir, items]) => (
                        <div key={dir} className="ideaDirGroup">
                          <div className="ideaDirRow">
                            <Folder size={13} />
                            <span>{dir}</span>
                          </div>
                          {items.map(({ file, idx }) => {
                            const { name } = splitPath(file.path);
                            const rem = remaining(file);
                            return (
                              <div
                                key={file.path}
                                className={
                                  "ideaFileRow " +
                                  (idx === selectedIdx ? "selected " : "") +
                                  (rem === 0 ? "resolved" : "")
                                }
                                onClick={() => setSelectedIdx(idx)}
                                onDoubleClick={() => openMergeEditor(idx)}
                              >
                                <span className="fileCell indent">
                                  <FileCode2 size={14} />
                                  <b>{name}</b>
                                </span>
                                <span>{sides.get(file.path) === "ours" && "✓ "}{file.ours_status}</span>
                                <span>{sides.get(file.path) === "theirs" && "✓ "}{file.theirs_status}</span>
                                <span>
                                  {rem === 0 ? (
                                    <small className="badge ahead">
                                      <Check size={10} />
                                      已解决
                                    </small>
                                  ) : (
                                    <small className="badge behind">
                                      {rem} 处冲突
                                    </small>
                                  )}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      ))
                    : files.map((file, idx) => {
                        const { name, dir } = splitPath(file.path);
                        const rem = remaining(file);
                        return (
                          <div
                            key={file.path}
                            className={
                              "ideaFileRow " +
                              (idx === selectedIdx ? "selected " : "") +
                              (rem === 0 ? "resolved" : "")
                            }
                            onClick={() => setSelectedIdx(idx)}
                            onDoubleClick={() => openMergeEditor(idx)}
                          >
                            <span className="fileCell" title={file.path}>
                              <FileCode2 size={14} />
                              <b>{name}</b>
                              {dir && <small className="dirHint">{dir}</small>}
                            </span>
                            <span>{sides.get(file.path) === "ours" && "✓ "}{file.ours_status}</span>
                            <span>{sides.get(file.path) === "theirs" && "✓ "}{file.theirs_status}</span>
                            <span>
                              {rem === 0 ? (
                                <small className="badge ahead">
                                  <Check size={10} />
                                  已解决
                                </small>
                              ) : (
                                <small className="badge behind">
                                  {rem} 处冲突
                                </small>
                              )}
                            </span>
                          </div>
                        );
                      })}
                </div>
              </div>

              <div className="ideaSideActions">
                {files[selectedIdx]?.choose_side && (
                  <p>二进制、编码或文件类型冲突，请整份选择一侧。选择已删除的一侧将删除文件。</p>
                )}
                <button
                  disabled={busy || !files[selectedIdx]}
                  onClick={() => acceptSideInList(selectedIdx, "ours")}
                >
                  接受您的更改 (Y)
                </button>
                <button
                  disabled={busy || !files[selectedIdx]}
                  onClick={() => acceptSideInList(selectedIdx, "theirs")}
                >
                  接受他们的 (T)
                </button>
                <button
                  className="primary"
                  disabled={busy || !files[selectedIdx] || files[selectedIdx].choose_side}
                  onClick={() => openMergeEditor(selectedIdx)}
                >
                  合并 (M)…
                </button>
                <hr />
                <button
                  disabled={busy || !files.length}
                  onClick={() => {
                    setSides(new Map(files.filter(f => f.choose_side).map(f => [f.path, "ours"])));
                    const next: Record<string, string> = Object.create(null);
                    for (const f of files) next[f.path] = f.ours;
                    setResults(next);
                  }}
                >
                  全部接受左侧
                </button>
                <button
                  disabled={busy || !files.length}
                  onClick={() => {
                    setSides(new Map(files.filter(f => f.choose_side).map(f => [f.path, "theirs"])));
                    const next: Record<string, string> = Object.create(null);
                    for (const f of files) next[f.path] = f.theirs;
                    setResults(next);
                  }}
                >
                  全部接受右侧
                </button>
              </div>
            </div>
          )}

          <div className="conflictFooter">
            <label className="groupCheck">
              <input
                type="checkbox"
                checked={groupByDir}
                onChange={(e) => setGroupByDir(e.target.checked)}
              />
              <span>按目录对文件分组</span>
            </label>
            <span className="resolveProgress">
              已解决 {resolvedCount} / {files.length} 个文件（双击文件进入三栏合并）
            </span>
            <i />
            <button disabled={busy} onClick={close}>
              关闭
            </button>
            <button
              className="primary"
              disabled={busy || loading || !allResolved}
              onClick={commitResolved}
            >
              {busy ? (
                <>
                  <Loader2 size={14} className="spin" />
                  正在提交…
                </>
              ) : (
                <>
                  <GitMerge size={14} />
                  应用并提交
                </>
              )}
            </button>
          </div>
        </>
      ) : (
        /* ==================== STAGE 2: IDEA 单文件三栏合并编辑器 ==================== */
        <>
          <div className="conflictTop">
            <h3>
              合并 {editingFile.path} 的修订
              <i />
              <button
                title="返回冲突列表"
                onClick={() => setEditingIdx(null)}
              >
                <X />
              </button>
            </h3>
            <div className="ideaEditorToolbar">
              <button
                disabled={draftConflicts === 0}
                title="上一处冲突"
                onClick={() => jumpToConflict(-1)}
              >
                <ArrowUp size={14} />
              </button>
              <button
                disabled={draftConflicts === 0}
                title="下一处冲突"
                onClick={() => jumpToConflict(1)}
              >
                <ArrowDown size={14} />
              </button>
              <em />
              <button
                disabled={draftConflicts === 0}
                onClick={() => setDraft(replaceAllConflicts(draft, "ours"))}
              >
                <ChevronsRight size={13} />
                应用左侧全部
              </button>
              <button
                disabled={draftConflicts === 0}
                onClick={() => setDraft(replaceAllConflicts(draft, "theirs"))}
              >
                <ChevronsLeft size={13} />
                应用右侧全部
              </button>
              <button
                disabled={draftConflicts === 0}
                onClick={() => setDraft(replaceAllConflicts(draft, "both"))}
              >
                <Layers size={13} />
                全部保留两侧
              </button>
              <button
                className={rawEdit ? "chosen" : ""}
                onClick={() => setRawEdit(!rawEdit)}
              >
                <Code2 size={13} />
                {rawEdit ? "切回三栏对比" : "手动编辑结果"}
              </button>
              <i />
              <span className="conflictCountLabel">
                {draftConflicts === 0
                  ? "所有冲突已处理"
                  : `${draftConflicts} 个冲突`}
              </span>
            </div>
          </div>

          {rawEdit ? (
            <div className="ideaRawWrap">
              <textarea
                className="ideaEditor"
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
              />
            </div>
          ) : (
            <div className="ideaThreePaneWrap">
              <div className="ideaThreeHead">
                <div className="ideaPaneHead ours">
                  来自 {request.target} 的更改（左侧）
                </div>
                <div className="ideaPaneHead result">结果（中间）</div>
                <div className="ideaPaneHead theirs">
                  来自 {request.source} 的更改（右侧）
                </div>
              </div>
              <div className="ideaThreeRows">
                {draftSegments.map((seg, idx) => {
                  if (seg.kind === "common") {
                    return (
                      <div key={idx} className="ideaRowCommon">
                        <pre>{seg.text}</pre>
                        <pre className="centerCol">{seg.text}</pre>
                        <pre>{seg.text}</pre>
                      </div>
                    );
                  }
                  const cIdx = conflictCursor++;
                  return (
                    <div
                      key={idx}
                      ref={(el) => {
                        conflictRefs.current[cIdx] = el;
                      }}
                      className="ideaRowConflict"
                    >
                      <div className="ideaSideBox ours">
                        <pre>{seg.ours || "(空)"}</pre>
                        <div className="ideaGutter leftGutter">
                          <button
                            title="忽略左侧（采用右侧）"
                            onClick={() =>
                              setDraft(
                                replaceOneConflict(draft, cIdx, "theirs"),
                              )
                            }
                          >
                            ×
                          </button>
                          <button
                            title="应用左侧到结果 (>>)"
                            onClick={() =>
                              setDraft(replaceOneConflict(draft, cIdx, "ours"))
                            }
                          >
                            »
                          </button>
                        </div>
                      </div>

                      <div className="ideaCenterBox">
                        <div className="ideaCenterBar">
                          <span>冲突 #{cIdx + 1}</span>
                          <i />
                          <button
                            onClick={() =>
                              setDraft(replaceOneConflict(draft, cIdx, "both"))
                            }
                          >
                            保留两侧
                          </button>
                        </div>
                        <div className="ideaCenterPreview">
                          等待选择左侧 » 或 « 右侧
                        </div>
                      </div>

                      <div className="ideaSideBox theirs">
                        <div className="ideaGutter rightGutter">
                          <button
                            title="应用右侧到结果 (<<)"
                            onClick={() =>
                              setDraft(
                                replaceOneConflict(draft, cIdx, "theirs"),
                              )
                            }
                          >
                            «
                          </button>
                          <button
                            title="忽略右侧（采用左侧）"
                            onClick={() =>
                              setDraft(replaceOneConflict(draft, cIdx, "ours"))
                            }
                          >
                            ×
                          </button>
                        </div>
                        <pre>{seg.theirs || "(空)"}</pre>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          <div className="conflictFooter">
            <button
              onClick={() => {
                setResults((old) => ({
                  ...old,
                  [editingFile.path]: editingFile.ours,
                }));
                setEditingIdx(null);
              }}
            >
              接受左侧
            </button>
            <button
              onClick={() => {
                setResults((old) => ({
                  ...old,
                  [editingFile.path]: editingFile.theirs,
                }));
                setEditingIdx(null);
              }}
            >
              接受右侧
            </button>
            <i />
            <button onClick={() => setEditingIdx(null)}>取消</button>
            <button className="primary" onClick={applyEditorAndBack}>
              应用
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
