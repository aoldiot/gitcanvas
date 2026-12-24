import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Archive,
  ArchiveRestore,
  Check,
  Columns2,
  Copy,
  FileCode2,
  Loader2,
  RefreshCw,
  RotateCcw,
  Rows3,
  Upload,
} from "lucide-react";
import { ContextMenu, type ContextMenuState } from "./ContextMenu";

export type WorkSnapshot = {
  branch: string;
  head: string;
  tree: string;
  files: string;
  stashes: number;
};

type FileItem = {
  path: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  code: string;
};

type SideRow =
  | { kind: "hunk"; text: string }
  | {
      kind: "line";
      leftNo?: number;
      leftText: string;
      leftType: "ctx" | "del" | "empty";
      rightNo?: number;
      rightText: string;
      rightType: "ctx" | "add" | "empty";
    };

function parseSideBySide(diffText: string): SideRow[] {
  const lines = diffText.split("\n");
  const rows: SideRow[] = [];
  let lNo = 0;
  let rNo = 0;
  let dels: Array<{ no: number; text: string }> = [];
  let adds: Array<{ no: number; text: string }> = [];

  const flushChanges = () => {
    const n = Math.max(dels.length, adds.length);
    for (let i = 0; i < n; i++) {
      const d = dels[i];
      const a = adds[i];
      rows.push({
        kind: "line",
        leftNo: d?.no,
        leftText: d ? d.text : "",
        leftType: d ? "del" : "empty",
        rightNo: a?.no,
        rightText: a ? a.text : "",
        rightType: a ? "add" : "empty",
      });
    }
    dels = [];
    adds = [];
  };

  for (const line of lines) {
    if (
      line.startsWith("diff --git ") ||
      line.startsWith("index ") ||
      line.startsWith("--- ") ||
      line.startsWith("+++ ")
    ) {
      continue;
    }
    if (line.startsWith("@@")) {
      flushChanges();
      const m = line.match(/@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
      if (m) {
        lNo = Number(m[1]);
        rNo = Number(m[2]);
      }
      rows.push({ kind: "hunk", text: line });
      continue;
    }
    if (line.startsWith("-")) {
      dels.push({ no: lNo++, text: line.slice(1) });
    } else if (line.startsWith("+")) {
      adds.push({ no: rNo++, text: line.slice(1) });
    } else if (line.startsWith("\\ No newline")) {
      continue;
    } else {
      flushChanges();
      const text = line.startsWith(" ") ? line.slice(1) : line;
      if (lNo === 0 && rNo === 0) {
        // Fallback for non-hunk text (e.g. "(二进制文件...)" or "(无文本差异)")
        rows.push({
          kind: "line",
          leftText: text,
          leftType: "ctx",
          rightText: text,
          rightType: "ctx",
        });
      } else {
        rows.push({
          kind: "line",
          leftNo: lNo++,
          leftText: text,
          leftType: "ctx",
          rightNo: rNo++,
          rightText: text,
          rightType: "ctx",
        });
      }
    }
  }
  flushChanges();
  return rows;
}

function splitPath(full: string) {
  const idx = full.lastIndexOf("/");
  if (idx < 0) return { name: full, dir: "" };
  return { name: full.slice(idx + 1), dir: full.slice(0, idx) };
}

export function WorkView({
  repo,
  snapshot,
  readError,
  reloadStatus,
  refreshRepo,
  pushAfterCommit,
}: {
  repo: string;
  snapshot?: WorkSnapshot;
  readError: string;
  reloadStatus: () => Promise<void>;
  refreshRepo: (target?: string, message?: string) => Promise<void>;
  pushAfterCommit: () => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffMode, setDiffMode] = useState<"split" | "unified">("split");
  const [preview, setPreview] = useState<{snapshot: typeof snapshot; path: string; fingerprint: string} | null>(null);
  const [diffText, setDiffText] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);

  const items: FileItem[] = useMemo(() => {
    const raw = (snapshot?.files || "").split("\0").filter(Boolean);
    return raw.map((row) => {
      const x = row[0];
      const y = row[1];
      const untracked = x === "?" && y === "?";
      const staged = !untracked && x !== " ";
      const unstaged = untracked || y !== " ";
      const code = untracked ? "U" : y !== " " ? y : x;
      return {
        path: row.slice(3),
        staged,
        unstaged,
        untracked,
        code,
      };
    });
  }, [snapshot?.files]);

  const stagedItems = useMemo(() => items.filter((it) => it.staged), [items]);
  const allStaged = items.length > 0 && items.every((it) => it.staged && !it.unstaged);
  const selectedItem = items.find((it) => it.path === selectedPath) ?? null;

  useEffect(() => {
    setPreview(null);
    setConfirmDiscard(null);
    setDiffText("");
    if (!repo || !selectedItem) {
      setDiffLoading(false);
      return;
    }
    let live = true;
    setDiffLoading(true);
    invoke<{text: string; fingerprint: string | null}>("file_diff", {
      path: repo,
      file: selectedItem.path,
      staged: selectedItem.staged && !selectedItem.unstaged,
      untracked: selectedItem.untracked,
    })
      .then(({text, fingerprint}) => {
        if (!live) return;
        setDiffText(text);
        if (fingerprint) setPreview({snapshot, path: selectedItem.path, fingerprint});
        else setDiffText(text + "\n无法核验文件内容，已禁用放弃操作。");
      })
      .catch((e) => {
        if (live) setDiffText("读取差异失败：" + String(e));
      })
      .finally(() => {
        if (live) setDiffLoading(false);
      });
    return () => {
      live = false;
    };
  }, [
    repo,
    selectedItem?.path,
    selectedItem?.staged,
    selectedItem?.unstaged,
    selectedItem?.untracked,
    snapshot,
  ]);

  const sideRows = useMemo(() => parseSideBySide(diffText), [diffText]);

  async function run(
    op:
      | "stage"
      | "unstage"
      | "stageall"
      | "unstageall"
      | "discard"
      | "commit"
      | "stash"
      | "stashpop",
    value = "",
    alsoPush = false,
  ) {
    if (!snapshot || busy || !repo) return;
    setBusy(true);
    setError("");
    setConfirmDiscard(null);
    try {
      if (op === "discard" && (preview?.snapshot !== snapshot || preview.path !== value)) {
        throw Error("请重新预览文件后再确认");
      }
      await invoke("edit_work", { path: repo, expected: snapshot, op, value, fingerprint: preview?.fingerprint });
      if (op === "commit") {
        setMessage("");
        setSelectedPath(null);
        await refreshRepo(snapshot.branch, "本地提交成功 · 未推送");
        if (alsoPush) await pushAfterCommit();
      } else {
        if (op === "discard" && selectedPath === value) setSelectedPath(null);
        await reloadStatus();
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function openFileMenu(e: React.MouseEvent, item: FileItem) {
    e.preventDefault();
    setSelectedPath(item.path);
    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: item.staged && !item.unstaged ? "取消暂存" : "暂存此文件",
          icon: <Check size={14} />,
          disabled: busy,
          onClick: () =>
            run(item.staged && !item.unstaged ? "unstage" : "stage", item.path),
        },
        {
          label: diffMode === "split" ? "切换为统一查看" : "切换为并排查看",
          icon: diffMode === "split" ? <Rows3 size={14} /> : <Columns2 size={14} />,
          onClick: () => setDiffMode(diffMode === "split" ? "unified" : "split"),
        },
        {
          label: "复制文件路径",
          icon: <Copy size={14} />,
          onClick: () => void navigator.clipboard.writeText(item.path),
        },
        { divider: true },
        {
          label: item.untracked ? "删除未跟踪文件…" : "回滚 / 放弃此文件更改…",
          icon: <RotateCcw size={14} />,
          danger: true,
          disabled: busy || !item.unstaged,
          onClick: () => setConfirmDiscard(item.path),
        },
      ],
    });
  }

  if (!snapshot) {
    return (
      <article className="workView emptyWork">
        {readError ? (
          <div role="alert">
            <strong>工作区读取失败</strong>
            <p>{readError}</p>
            <button onClick={() => void reloadStatus()}>
              <RefreshCw size={15} />重新读取工作区
            </button>
          </div>
        ) : <p aria-live="polite">正在读取工作区…</p>}
      </article>
    );
  }

  return (
    <article className="workView">
      <div className="workLeft">
        <div className="workToolbar">
          <label className="workCheckAll" title="全选 / 全不选（暂存 / 取消暂存）">
            <input
              type="checkbox"
              disabled={busy || items.length === 0}
              checked={allStaged}
              onChange={() => run(allStaged ? "unstageall" : "stageall")}
            />
            <strong>
              更改 ({items.length})
            </strong>
          </label>
          <i />
          <button
            disabled={busy || items.length === 0}
            title="将当前所有未提交修改储藏到 Stash"
            onClick={() => run("stash", message)}
          >
            <Archive size={14} />
            储藏
          </button>
          <button
            disabled={busy || !snapshot?.stashes}
            title="恢复最近一条储藏"
            onClick={() => run("stashpop")}
          >
            <ArchiveRestore size={14} />
            恢复{snapshot?.stashes ? ` (${snapshot.stashes})` : ""}
          </button>
          <button disabled={busy} title="刷新工作区状态" onClick={reloadStatus}>
            <RefreshCw size={14} />
          </button>
        </div>

        {error && (
          <p className="workError" role="alert">
            {error}
          </p>
        )}

        <div className="workSections">
          {items.length ? (
            items.map((item) => {
              const { name, dir } = splitPath(item.path);
              const isChecked = item.staged && !item.unstaged;
              const isSel = selectedPath === item.path;
              return (
                <div
                  key={item.path}
                  onContextMenu={(e) => openFileMenu(e, item)}
                  className={"workFile " + (isSel ? "selected" : "")}
                >
                  <input
                    type="checkbox"
                    className="workFileCheck"
                    disabled={busy}
                    checked={isChecked}
                    title={isChecked ? "取消暂存" : "勾选以暂存"}
                    onChange={() =>
                      run(isChecked ? "unstage" : "stage", item.path)
                    }
                  />
                  <button
                    className="workFileBtn"
                    onClick={() => setSelectedPath(item.path)}
                    title={item.path + " · 右键打开文件菜单"}
                  >
                    <code className={"st st-" + item.code}>{item.code}</code>
                    <span className="workFileName">{name}</span>
                    {dir && <small className="dirHint">{dir}</small>}
                  </button>
                  {confirmDiscard === item.path && (
                    <div className="discardConfirm">
                      <button
                        className="danger"
                        disabled={busy || preview?.path !== item.path || preview.snapshot !== snapshot}
                        onClick={() => run("discard", item.path)}
                      >
                        确认放弃
                      </button>
                      <button
                        disabled={busy}
                        onClick={() => setConfirmDiscard(null)}
                      >
                        取消
                      </button>
                    </div>
                  )}
                </div>
              );
            })
          ) : (
            <p className="emptyDiff">工作区干净，没有未提交的更改</p>
          )}
        </div>

        <div className="commitBox">
          <textarea
            rows={3}
            disabled={busy}
            placeholder="填写提交信息（勾选上方文件即可提交）…"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <div className="commitBtns">
            <button
              className="primary"
              disabled={busy || !message.trim() || stagedItems.length === 0}
              onClick={() => run("commit", message, false)}
            >
              <Check size={14} />
              提交 ({stagedItems.length})
            </button>
            <button
              disabled={busy || !message.trim() || stagedItems.length === 0}
              onClick={() => run("commit", message, true)}
              title="提交已勾选文件并推送到远程"
            >
              <Upload size={14} />
              提交并推送
            </button>
          </div>
        </div>
      </div>

      <div className="workRight">
        {selectedItem ? (
          <>
            <div className="diffHeader">
              <FileCode2 size={15} />
              <code title={selectedItem.path}>{selectedItem.path}</code>
              <small className="badge synced">
                {selectedItem.staged && !selectedItem.unstaged
                  ? "已暂存"
                  : selectedItem.untracked
                    ? "新文件"
                    : "未暂存"}
              </small>
              {diffLoading && <Loader2 size={14} className="spin" />}
              <div className="diffModeSwitch">
                <button
                  className={diffMode === "split" ? "chosen" : ""}
                  onClick={() => setDiffMode("split")}
                  title="左右并排对比查看"
                >
                  <Columns2 size={13} />
                  并排查看
                </button>
                <button
                  className={diffMode === "unified" ? "chosen" : ""}
                  onClick={() => setDiffMode("unified")}
                  title="统一视图查看"
                >
                  <Rows3 size={13} />
                  统一查看
                </button>
              </div>
            </div>

            {diffMode === "split" ? (
              <div className="splitDiffWrap">
                <div className="splitDiffHead">
                  <span>原版本 (HEAD)</span>
                  <span>您的版本 (工作区)</span>
                </div>
                <div className="splitDiffBody">
                  {sideRows.map((row, i) =>
                    row.kind === "hunk" ? (
                      <div key={i} className="splitHunk">
                        {row.text}
                      </div>
                    ) : (
                      <div key={i} className="splitRow">
                        <div className={"splitCell " + row.leftType}>
                          <span className="ln">{row.leftNo ?? ""}</span>
                          <span className="code">{row.leftText || " "}</span>
                        </div>
                        <div className={"splitCell " + row.rightType}>
                          <span className="ln">{row.rightNo ?? ""}</span>
                          <span className="code">{row.rightText || " "}</span>
                        </div>
                      </div>
                    ),
                  )}
                </div>
              </div>
            ) : (
              <div className="diffBody">
                {diffText.split("\n").map((line, i) => {
                  const cls =
                    line.startsWith("+++") || line.startsWith("---")
                      ? "diffMeta"
                      : line.startsWith("@@")
                        ? "diffHunk"
                        : line.startsWith("+")
                          ? "diffAdd"
                          : line.startsWith("-")
                            ? "diffDel"
                            : "";
                  return (
                    <div key={i} className={"diffLine " + cls}>
                      {line || " "}
                    </div>
                  );
                })}
              </div>
            )}
          </>
        ) : (
          <div className="diffEmpty">
            <FileCode2 size={28} />
            <p>点击左侧任意变更文件，查看并排或统一代码对比</p>
          </div>
        )}
      </div>

      {ctxMenu && <ContextMenu menu={ctxMenu} close={() => setCtxMenu(null)} />}
    </article>
  );
}
