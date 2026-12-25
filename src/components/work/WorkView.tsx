import { Modal } from "../git/Actions";
import { StashDialog } from "./StashDialog";
import { WorkDiff } from "./WorkDiff";
import { workFiles } from "../../lib/workModel";
import { useEffect, useMemo, useState } from "react";
import { invoke } from "../../lib/gitInvoke";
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
import { ContextMenu, type ContextMenuState } from "../common/ContextMenu";

export type WorkSnapshot = {
  branch: string;
  head: string;
  tree: string;
  files: string;
  stashes: number;
};

type FileItem = ReturnType<typeof workFiles>[number];

function splitPath(full: string) {
  const idx = full.lastIndexOf("/");
  if (idx < 0) return { name: full, dir: "" };
  return { name: full.slice(idx + 1), dir: full.slice(0, idx) };
}

export function WorkView({
  repo,
  snapshot,
  readError,
  refreshing,
  updatedAt,
  reloadStatus,
  refreshRepo,
  pushAfterCommit,
}: {
  repo: string;
  snapshot?: WorkSnapshot;
  readError: string;
  refreshing: boolean;
  updatedAt: string;
  reloadStatus: () => Promise<void>;
  refreshRepo: (target?: string, message?: string) => Promise<void>;
  pushAfterCommit: () => Promise<void>;
}) {
  const [writing, setBusy] = useState(false);
  const busy = writing || !!readError;
  const [indexSide, setSide] = useState(false);
  const [confirm, setConfirm] = useState<{
    snapshot: WorkSnapshot;
    push: boolean;
  }>();

  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [selectedPath, setSelectedPath] = useState<string | null>(null);
  const [diffMode, setDiffMode] = useState<"split" | "unified">("split");
  const [leftW, setLeftW] = useState(() =>
    Number(localStorage.getItem("w:workLeft") || 320),
  );
  useEffect(() => localStorage.setItem("w:workLeft", String(leftW)), [leftW]);
  function startResize(e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = leftW;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      setLeftW(Math.max(220, Math.min(580, startW + (ev.clientX - startX))));
    };
    const up = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("lostpointercapture", up);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", up);
    el.addEventListener("lostpointercapture", up);
  }
  const [preview, setPreview] = useState<{
    snapshot: typeof snapshot;
    path: string;
    fingerprint: string;
  } | null>(null);
  const [diffText, setDiffText] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [confirmDiscard, setConfirmDiscard] = useState<string | null>(null);
  const [checkedUnstaged, setCheckedUnstaged] = useState<Set<string>>(() => new Set());
  const [checkedStaged, setCheckedStaged] = useState<Set<string>>(() => new Set());
  const [confirmBatchDiscard, setConfirmBatchDiscard] = useState(false);
  const [stashOpen, setStashOpen] = useState(false);

  async function runBatchFiles(
    op: "stage" | "unstage" | "discard",
    paths: string[],
  ) {
    if (!snapshot || busy || !repo || !paths.length) return;
    setBusy(true);
    setError("");
    setConfirmBatchDiscard(false);
    try {
      let cur = snapshot;
      for (const file of paths) {
        let fp: string | undefined;
        if (op === "discard") {
          const item = workFiles(cur.files).find((it) => it.path === file && it.unstaged);
          if (!item) continue;
          const res = await invoke<{ text: string; fingerprint: string | null }>("file_diff", {
            path: repo,
            file,
            staged: false,
            untracked: item.untracked,
          });
          if (!res.fingerprint) {
            throw Error(`无法核验文件 ${file} 的内容，已取消放弃操作。`);
          }
          fp = res.fingerprint;
        }
        await invoke("edit_work", {
          path: repo,
          expected: cur,
          op,
          value: file,
          fingerprint: fp,
        });
        cur = await invoke<WorkSnapshot>("work_status", { path: repo });
      }
      if (op === "stage" || op === "discard") setCheckedUnstaged(new Set());
      if (op === "discard" && selectedPath && paths.includes(selectedPath)) {
        setSelectedPath(null);
      }
      if (op === "unstage") setCheckedStaged(new Set());
      await reloadStatus();
    } catch (e) {
      setError(String(e));
      await reloadStatus();
    } finally {
      setBusy(false);
    }
  }

  const items = useMemo(
    () => workFiles(snapshot?.files || ""),
    [snapshot?.files],
  );
  const stagedItems = useMemo(() => items.filter((it) => it.staged), [items]);
  const unstagedItems = useMemo(
    () => items.filter((it) => it.unstaged),
    [items],
  );
  const selectedItem =
    items.find(
      (it) => it.path === selectedPath && (indexSide ? it.staged : it.unstaged),
    ) ?? items.find((it) => it.path === selectedPath);
  const staged =
    !!selectedItem?.staged && (indexSide || !selectedItem.unstaged);
  const [loadedPath, setLoadedPath] = useState("");
  function select(path: string, side: boolean) {
    setSelectedPath(path);
    setSide(side);
  }
  const viewKey = selectedPath + ":" + staged;
  const confirmStale =
    confirm &&
    (!snapshot ||
      !!readError ||
      confirm.snapshot.tree !== snapshot.tree ||
      confirm.snapshot.branch !== snapshot.branch ||
      confirm.snapshot.head !== snapshot.head ||
      confirm.snapshot.files !== snapshot.files);
  useEffect(() => {
    if (selectedItem) setSide(staged);
  }, [staged, selectedItem?.path]);
  useEffect(() => {
    if (!selectedItem) setPreview(null);

    if (!repo || !selectedItem) {
      setDiffText("");
      setDiffLoading(false);
      return;
    }
    let live = true;
    setDiffLoading(true);
    invoke<{ text: string; fingerprint: string | null }>("file_diff", {
      path: repo,
      file: selectedItem.path,
      staged,
      untracked: selectedItem.untracked,
    })
      .then(({ text, fingerprint }) => {
        if (!live) return;
        setLoadedPath(viewKey);
        setDiffText(text);
        if (fingerprint)
          setPreview({ snapshot, path: selectedItem.path, fingerprint });
        else setDiffText(text + "\n无法核验文件内容，已禁用放弃操作。");
      })
      .catch((e) => {
        if (live) {
          setPreview(null);
          setLoadedPath(viewKey);
          setDiffText("读取差异失败：" + String(e));
        }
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
    staged,
    selectedItem?.staged,
    selectedItem?.unstaged,
    selectedItem?.untracked,
    snapshot,
  ]);

  useEffect(
    () => setConfirmDiscard(null),
    [selectedPath, staged, snapshot?.tree, preview?.fingerprint],
  );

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
    setConfirm(undefined);
    setBusy(true);
    setError("");
    setConfirmDiscard(null);
    try {
      if (
        op === "discard" &&
        (preview?.snapshot !== snapshot || preview.path !== value)
      ) {
        throw Error("请重新预览文件后再确认");
      }
      await invoke("edit_work", {
        path: repo,
        expected: snapshot,
        op,
        value,
        fingerprint: preview?.fingerprint,
      });
      if (op === "commit") {
        setMessage("");
        if (!selectedItem?.unstaged) setSelectedPath(null);
        await refreshRepo(snapshot.branch, "本地提交成功 · 未推送");
        if (alsoPush) await pushAfterCommit();
      } else {
        if (op === "discard" && selectedPath === value) setSelectedPath(null);
        await reloadStatus();
      }
    } catch (e) {
      setError(String(e));
      await reloadStatus();
    } finally {
      setBusy(false);
    }
  }

  function openFileMenu(e: React.MouseEvent, item: FileItem, side: boolean) {
    e.preventDefault();
    select(item.path, side);
    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: side ? "取消暂存" : "暂存此文件",
          icon: <Check size={14} />,
          disabled: busy,
          onClick: () => run(side ? "unstage" : "stage", item.path),
        },
        {
          label: diffMode === "split" ? "切换为统一查看" : "切换为并排查看",
          icon:
            diffMode === "split" ? <Rows3 size={14} /> : <Columns2 size={14} />,
          onClick: () =>
            setDiffMode(diffMode === "split" ? "unified" : "split"),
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
          disabled: busy || side || !item.unstaged,
          onClick: () => setConfirmDiscard(item.path),
        },
      ],
    });
  }

  const fileGroups = useMemo(
    () => (
      <div className="workSections">
        {items.length ? (
          [false, true].map((side) => {
            const group = side ? stagedItems : unstagedItems;
            const checked = side ? checkedStaged : checkedUnstaged;
            const setChecked = side ? setCheckedStaged : setCheckedUnstaged;
            const validChecked = group
              .map((g) => g.path)
              .filter((p) => checked.has(p));
            const allChecked =
              group.length > 0 && validChecked.length === group.length;
            return (
              <div key={String(side)} className="workGroup">
                <div className="workGroupHead">
                  <label className="workCheckAll">
                    <input
                      type="checkbox"
                      disabled={busy || !group.length}
                      checked={allChecked}
                      onChange={() =>
                        setChecked(
                          allChecked
                            ? new Set()
                            : new Set(group.map((g) => g.path)),
                        )
                      }
                    />
                    <h4>
                      {side ? "已暂存" : "未暂存"} ({group.length})
                    </h4>
                  </label>
                  <div className="workGroupActions">
                    {validChecked.length > 0 ? (
                      <>
                        {!side &&
                          (confirmBatchDiscard ? (
                            <>
                              <button
                                className="danger"
                                disabled={busy}
                                onClick={() =>
                                  void runBatchFiles("discard", validChecked)
                                }
                              >
                                确认放弃({validChecked.length})
                              </button>
                              <button
                                disabled={busy}
                                onClick={() => setConfirmBatchDiscard(false)}
                              >
                                取消
                              </button>
                            </>
                          ) : (
                            <button
                              disabled={busy}
                              title="放弃已勾选文件的修改"
                              onClick={() => setConfirmBatchDiscard(true)}
                            >
                              放弃({validChecked.length})
                            </button>
                          ))}
                        <button
                          disabled={busy}
                          onClick={() =>
                            void runBatchFiles(
                              side ? "unstage" : "stage",
                              validChecked,
                            )
                          }
                        >
                          {side
                            ? `取消暂存(${validChecked.length})`
                            : `暂存(${validChecked.length})`}
                        </button>
                      </>
                    ) : (
                      <button
                        disabled={busy || !group.length}
                        onClick={() => run(side ? "unstageall" : "stageall")}
                      >
                        {side ? "全部取消暂存" : "全部暂存"}
                      </button>
                    )}
                  </div>
                </div>
                {group.map((item) => {
                  const { name, dir } = splitPath(item.path);
                  const isSel = selectedPath === item.path && side === staged;
                  const code = side ? item.indexCode : item.workCode;
                  const isChecked = checked.has(item.path);
                  return (
                    <div
                      key={item.path}
                      onContextMenu={(e) => openFileMenu(e, item, side)}
                      className={"workFile " + (isSel ? "selected" : "")}
                    >
                      <input
                        type="checkbox"
                        className="workFileCheck"
                        disabled={busy}
                        checked={isChecked}
                        onChange={() => {
                          setChecked((old) => {
                            const next = new Set(old);
                            if (next.has(item.path)) next.delete(item.path);
                            else next.add(item.path);
                            return next;
                          });
                        }}
                      />
                      <button
                        className="workFileBtn"
                        onClick={() => select(item.path, side)}
                        title={item.path + " · 右键打开文件菜单"}
                      >
                        <code className={"st st-" + code}>{code}</code>
                        <span className="workFileName">{name}</span>
                        {dir && <small className="dirHint">{dir}</small>}
                      </button>
                      <button
                        className="stageAction"
                        disabled={busy}
                        onClick={() =>
                          run(side ? "unstage" : "stage", item.path)
                        }
                      >
                        {side ? "取消暂存" : "暂存"}
                      </button>
                      {!side && isSel && confirmDiscard === item.path && (
                        <div className="discardConfirm">
                          <button
                            className="danger"
                            disabled={
                              busy ||
                              preview?.path !== item.path ||
                              preview.snapshot !== snapshot
                            }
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
                })}
              </div>
            );
          })
        ) : (
          <p className="emptyDiff">
            {readError
              ? "上次读取时没有更改，当前状态未知"
              : "工作区干净，没有未提交的更改"}
          </p>
        )}
      </div>
    ),
    [
      items,
      stagedItems,
      unstagedItems,
      selectedPath,
      staged,
      confirmDiscard,
      confirmBatchDiscard,
      checkedUnstaged,
      checkedStaged,
      preview,
      snapshot,
      diffMode,
      busy,
      readError,
    ],
  );

  if (!snapshot) {
    return (
      <article className="workView emptyWork">
        {readError ? (
          <div role="alert">
            <strong>工作区读取失败</strong>
            <p>{readError}</p>
            <button onClick={() => void reloadStatus()}>
              <RefreshCw size={15} />
              重新读取工作区
            </button>
          </div>
        ) : (
          <p aria-live="polite">正在读取工作区…</p>
        )}
      </article>
    );
  }

  return (
    <article className="workView">
      <div className="workLeft" style={{ width: leftW }}>
        <div className="workToolbar">
          <strong>更改 ({items.length})</strong>
          <small>
            {readError ? "已过期" : refreshing ? "刷新中…" : updatedAt}
          </small>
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
            title="查看恢复区文件并多选恢复"
            onClick={() => setStashOpen(true)}
          >
            <ArchiveRestore size={14} />
            恢复{snapshot?.stashes ? ` (${snapshot.stashes})` : ""}
          </button>
          <button
            disabled={writing}
            title="刷新工作区状态"
            onClick={reloadStatus}
          >
            <RefreshCw size={14} />
          </button>
        </div>

        {readError && (
          <p className="workError" role="alert">
            {readError}
            <button onClick={reloadStatus}>重试</button>
          </p>
        )}
        {error && (
          <p className="workError" role="alert">
            {error}
          </p>
        )}

        {fileGroups}
        <div className="commitBox">
          <textarea
            rows={3}
            disabled={busy}
            placeholder="填写提交信息，仅提交已暂存内容…"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
          />
          <div className="commitBtns">
            <button
              className="primary"
              disabled={busy || !message.trim() || stagedItems.length === 0}
              onClick={() => setConfirm({ snapshot, push: false })}
            >
              <Check size={14} />
              提交 ({stagedItems.length})
            </button>
            <button
              disabled={busy || !message.trim() || stagedItems.length === 0}
              onClick={() => setConfirm({ snapshot, push: true })}
              title="提交已暂存内容后预览推送"
            >
              <Upload size={14} />
              提交并推送
            </button>
          </div>
        </div>
      </div>

      <div
        className="resizer"
        title="拖动调整更改栏宽度"
        onPointerDown={startResize}
      />
      <div className="workRight">
        {selectedItem ? (
          <>
            <div className="diffHeader">
              <FileCode2 size={15} />
              <code title={selectedItem.path}>{selectedItem.path}</code>
              <small className="badge synced">
                {staged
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

            <WorkDiff
              key={selectedPath}
              split={diffMode === "split"}
              staged={staged}
              pending={loadedPath !== viewKey}
              text={loadedPath.startsWith(selectedPath + ":") ? diffText : ""}
            />
          </>
        ) : (
          <div className="diffEmpty">
            <FileCode2 size={28} />
            <p>点击左侧任意变更文件，查看并排或统一代码对比</p>
          </div>
        )}
      </div>

      {confirm && (
        <Modal
          title="确认提交已暂存内容"
          close={() => setConfirm(undefined)}
          busy={writing}
        >
          <p>本地分支 {confirm.snapshot.branch} · 仅提交以下文件的已暂存内容</p>
          <pre>{message}</pre>
          <pre>
            {workFiles(confirm.snapshot.files)
              .filter((it) => it.staged)
              .map((it) => it.path + (it.unstaged ? " （仅暂存部分）" : ""))
              .join("\n")}
          </pre>
          {confirm.push && <p>提交完成后将打开推送预览。</p>}
          {confirmStale && (
            <p role="alert">工作区或暂存区已变化，请关闭并重新核对。</p>
          )}
          <div className="mergeActions">
            <button onClick={() => setConfirm(undefined)}>取消</button>
            <button
              disabled={busy || confirmStale || refreshing}
              className="primary"
              onClick={() => run("commit", message, confirm.push)}
            >
              确认提交
            </button>
          </div>
        </Modal>
      )}
      {stashOpen && repo && (
        <StashDialog
          repo={repo}
          close={() => setStashOpen(false)}
          restored={async () => {
            await reloadStatus();
          }}
        />
      )}
      {ctxMenu && <ContextMenu menu={ctxMenu} close={() => setCtxMenu(null)} />}
    </article>
  );
}
