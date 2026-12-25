import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Copy,
  FileCode2,
  GitBranch,
  Loader2,
  Tag,
} from "lucide-react";
import { ago, type Branch, type Commit } from "../../lib/data";
import type { RemoteBranch } from "../git/Remote";
import { draft, listenDraft } from "../ide/drafts";
import { HistoryEditor, type HistoryActions } from "./HistoryEditor";

function formatSmartTime(unixSec: number) {
  const d = new Date(unixSec * 1000);
  const now = new Date();
  const diffMin = Math.floor((now.getTime() - d.getTime()) / 60000);
  if (diffMin < 60) return ago(unixSec);
  const hhmm = d.toLocaleTimeString("sv-SE").slice(0, 5);
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `今天 ${hhmm}`;
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYest =
    d.getFullYear() === yest.getFullYear() &&
    d.getMonth() === yest.getMonth() &&
    d.getDate() === yest.getDate();
  if (isYest) return `昨天 ${hhmm}`;
  return d.toLocaleString("sv-SE").slice(0, 16);
}

type ChangedFile = {
  status: string;
  path: string;
  name: string;
  dir: string;
};

function parseFiles(raw: string): ChangedFile[] {
  return raw
    .trimEnd()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const parts = line.split("\t");
      const status = (parts[0] || "M").charAt(0);
      const path = parts[parts.length - 1] || "";
      const slash = path.lastIndexOf("/");
      return {
        status,
        path,
        name: slash < 0 ? path : path.slice(slash + 1),
        dir: slash < 0 ? "" : path.slice(0, slash),
      };
    })
    .filter((f) => f.path);
}

export function HistoryView({
  repo,
  actions,
  branchLabel,
  loading,
  log,
  activeOid,
  rows,
  remoteBranches,
  filterMatched,
  onSelect,
  onCopyOid,
}: {
  actions: HistoryActions;
  repo: string;
  branchLabel: string;
  loading?: boolean;
  log: Commit[];
  activeOid?: string;
  rows: Branch[];
  remoteBranches: RemoteBranch[];
  filterMatched?: Set<string> | null;
  onSelect: (index: number) => void;
  onCopyOid?: (oid: string) => void;
}) {
  const rootRef = useRef<HTMLDivElement>(null);


  const [detailH, setDetailH] = useState(() =>
    Number(localStorage.getItem("h:detailH") || 320),
  );
  const [leftW, setLeftW] = useState(() =>
    Number(localStorage.getItem("w:histLeft") || 380),
  );
  const [metaH, setMetaH] = useState(() =>
    Number(localStorage.getItem("h:histMeta") || 156),
  );
  useEffect(() => localStorage.setItem("h:detailH", String(detailH)), [detailH]);
  useEffect(() => localStorage.setItem("w:histLeft", String(leftW)), [leftW]);
  useEffect(() => localStorage.setItem("h:histMeta", String(metaH)), [metaH]);

  function dragResize(
    axis: "x" | "y",
    startVal: number,
    invert: boolean,
    min: number,
    max: number,
    setter: (v: number) => void,
    e: React.PointerEvent<HTMLDivElement>,
  ) {
    e.preventDefault();
    const startPos = axis === "x" ? e.clientX : e.clientY;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const delta = (axis === "x" ? ev.clientX : ev.clientY) - startPos;
      const next = startVal + (invert ? -delta : delta);
      setter(Math.max(min, Math.min(max, Math.round(next))));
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

  const localByOid = useMemo(() => {
    const map = new Map<string, Branch[]>();
    for (const r of rows) {
      const list = map.get(r.oid) ?? [];
      list.push(r);
      map.set(r.oid, list);
    }
    return map;
  }, [rows]);

  const remoteByOid = useMemo(() => {
    const map = new Map<string, RemoteBranch[]>();
    for (const rb of remoteBranches) {
      const list = map.get(rb.oid) ?? [];
      list.push(rb);
      map.set(rb.oid, list);
    }
    return map;
  }, [remoteBranches]);

  const visible = useMemo(
    () =>
      log
        .map((commit, index) => ({ commit, index }))
        .filter(({ commit }) => !filterMatched || filterMatched.has(commit.oid)),
    [log, filterMatched],
  );

  const activeCommit = useMemo(
    () => visible.find((v) => v.commit.oid === activeOid)?.commit ?? visible[0]?.commit,
    [visible, activeOid],
  );

  const [files, setFiles] = useState<ChangedFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [selectedFile, setSelectedFile] = useState<string>("");
  const [diffText, setDiffText] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const currentBranch = rows.find((row) => row.head)?.name ?? "";
  const [, refreshDrafts] = useState(0);
  useEffect(() => {
    const dirty = new Set<string>();
    return listenDraft((root, branch, path, value) => {
      if (root !== repo || currentBranch !== branch) return;
      const changed = value.content !== value.savedContent;
      if (changed && dirty.has(path)) return;
      if (changed) dirty.add(path);
      else dirty.delete(path);
      refreshDrafts((n) => n + 1);
    });
  }, [repo, currentBranch]);

  useEffect(() => {
    if (!repo || !activeCommit) {
      setFiles([]);
      setSelectedFile("");
      setDiffText("");
      return;
    }
    let live = true;
    setFilesLoading(true);
    setFiles([]);
    setSelectedFile("");
    setDiffText("");
    invoke<string>("commit_files", {
      path: repo,
      oid: activeCommit.oid,
      base: "",
    })
      .then((raw) => {
        if (!live) return;
        const parsed = parseFiles(raw);
        setFiles(parsed);
        setSelectedFile(parsed[0]?.path ?? "");
      })
      .catch(() => {
        if (live) setFiles([]);
      })
      .finally(() => {
        if (live) setFilesLoading(false);
      });
    return () => {
      live = false;
    };
  }, [repo, activeCommit?.oid]);

  useEffect(() => {
    if (!repo || !activeCommit || !selectedFile) {
      setDiffText("");
      return;
    }
    let live = true;
    setDiffLoading(true);
    invoke<string>("commit_file_diff", {
      path: repo,
      oid: activeCommit.oid,
      base: "",
      file: selectedFile,
    })
      .then((raw) => {
        if (live) setDiffText(raw || "(无文本差异)");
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
  }, [repo, activeCommit?.oid, selectedFile]);

  const activeLocals = activeCommit ? (localByOid.get(activeCommit.oid) ?? []) : [];
  const activeRemotes = activeCommit ? (remoteByOid.get(activeCommit.oid) ?? []) : [];

  return (
    <div ref={rootRef} className="stHistory">
      <div className="stTableWrap">
        <div className="stTableHead">
          <span className="stColGraph">图表</span>
          <span className="stColDesc">
            描述
            {branchLabel && (
              <small className="stBranchBadge">
                <GitBranch size={11} />
                {branchLabel}
              </small>
            )}
          </span>
          <span className="stColHash">提交</span>
          <span className="stColAuthor">作者</span>
          <span className="stColDate">日期</span>
        </div>
        <div className="stTableBody">
          {loading ? (
            <div className="conflictEmpty">
              <Loader2 size={16} className="spin" />
              <span>正在加载提交历史…</span>
            </div>
          ) : visible.length ? (
            visible.map(({ commit, index }, pos) => {
              const locals = localByOid.get(commit.oid) ?? [];
              const remotes = remoteByOid.get(commit.oid) ?? [];
              const isCurrent = commit.oid === activeCommit?.oid;
              return (
                <button
                  key={commit.oid}
                  type="button"
                  className={"stRow " + (isCurrent ? "current" : "")}
                  onClick={() => {
                    if (!isCurrent && draft(repo, currentBranch, selectedFile) &&
                        !window.confirm("切换提交？未保存的修改将保留为本次会话的草稿。")) return;
                    onSelect(index);
                  }}
                  title={`${commit.title}\n${commit.oid} · ${commit.author}`}
                >
                  <span className="stColGraph" aria-hidden="true">
                    {pos > 0 && <i className="glLineTop" />}
                    <b className="glDot" />
                    {pos < visible.length - 1 && <i className="glLineBot" />}
                  </span>
                  <span className="stColDesc">
                    {locals.map((b) => (
                      <span
                        key={"l:" + b.name}
                        className={"glRef " + (b.head ? "head" : "local")}
                      >
                        <Tag size={10} />
                        {b.name}
                      </span>
                    ))}
                    {remotes.map((rb) => (
                      <span key={"r:" + rb.full} className="glRef remote">
                        <Tag size={10} />
                        {rb.full}
                      </span>
                    ))}
                    <span className="stRowTitle">{commit.title}</span>
                  </span>
                  <code className="stColHash">{commit.oid.slice(0, 8)}</code>
                  <span className="stColAuthor">{commit.author}</span>
                  <span className="stColDate">{formatSmartTime(commit.time)}</span>
                </button>
              );
            })
          ) : (
            <p className="emptyDiff" style={{ padding: 20 }}>
              没有匹配的提交记录
            </p>
          )}
        </div>
      </div>

      {activeCommit && (
        <>
          <div
            className="resizerH"
            title="上下拖动调整提交列表与详情高度"
            onPointerDown={(e) => {
              const totalH = rootRef.current?.clientHeight ?? 700;
              dragResize("y", detailH, true, 160, Math.max(240, totalH - 120), setDetailH, e);
            }}
          />
          <div className="stDetailSplit" style={{ height: detailH }}>
            <div className="stDetailLeft" style={{ width: leftW }}>
              <div className="stFilesBox">
                <div className="stSubHead">
                  <span>变更文件 ({files.length})</span>
                  {filesLoading && <Loader2 size={12} className="spin" />}
                  <i />
                  <small className="dirHint">双击对比</small>
                </div>
                <div className="stFilesList">
                  {!filesLoading && files.length === 0 ? (
                    <p className="emptyDiff" style={{ padding: 12 }}>
                      无文件变更
                    </p>
                  ) : (
                    files.map((f) => (
                      <button
                        key={f.path}
                        type="button"
                        className={"stFileRow " + (selectedFile === f.path ? "selected" : "")}
                        onClick={() => setSelectedFile(f.path)}
                        onDoubleClick={() => {
                          setSelectedFile(f.path);
                          setModalOpen(true);
                        }}
                        title={f.path + " · 双击打开双栏/单栏对比"}
                      >
                        <code className={"st st-" + f.status}>{f.status}</code>
                        <span className="workFileName">
                          {draft(repo, currentBranch, f.path) && <b title="未保存草稿">● </b>}
                          {f.name}
                        </span>
                        {f.dir && <small className="dirHint">{f.dir}</small>}
                      </button>
                    ))
                  )}
                </div>
              </div>
              <div
                className="resizerH"
                title="上下拖动调整变更文件与提交信息高度"
                onPointerDown={(e) =>
                  dragResize("y", metaH, true, 84, Math.max(120, detailH - 80), setMetaH, e)
                }
              />
              <div className="stCommitMeta" style={{ height: metaH }}>
                <div className="stMetaTitle">{activeCommit.title}</div>
                <dl>
                  <dt>提交</dt>
                  <dd>
                    <code>{activeCommit.oid.slice(0, 12)}</code>
                    <button
                      type="button"
                      title="复制完整提交 ID"
                      onClick={() => {
                        navigator.clipboard.writeText(activeCommit.oid).catch(() => {});
                        onCopyOid?.(activeCommit.oid);
                      }}
                    >
                      <Copy size={12} />
                    </button>
                  </dd>
                  <dt>父级</dt>
                  <dd>
                    <code>
                      {activeCommit.parents
                        .split(" ")
                        .filter(Boolean)
                        .map((p) => p.slice(0, 8))
                        .join(", ") || "无"}
                    </code>
                  </dd>
                  <dt>作者</dt>
                  <dd>{activeCommit.author}</dd>
                  <dt>日期</dt>
                  <dd>
                    {new Date(activeCommit.time * 1000)
                      .toLocaleString("sv-SE")
                      .slice(0, 19)}
                  </dd>
                  {(activeLocals.length > 0 || activeRemotes.length > 0) && (
                    <>
                      <dt>标签</dt>
                      <dd className="stMetaTags">
                        {activeLocals.map((b) => (
                          <span key={"ml:" + b.name} className={"glRef " + (b.head ? "head" : "local")}>
                            {b.name}
                          </span>
                        ))}
                        {activeRemotes.map((rb) => (
                          <span key={"mr:" + rb.full} className="glRef remote">
                            {rb.full}
                          </span>
                        ))}
                      </dd>
                    </>
                  )}
                </dl>
              </div>
            </div>

            <div
              className="resizer"
              title="左右拖动调整文件列表与代码对比宽度"
              onPointerDown={(e) => {
                const totalW = rootRef.current?.clientWidth ?? 1000;
                dragResize("x", leftW, false, 220, Math.max(300, totalW - 260), setLeftW, e);
              }}
            />

            <div className="stDetailRight">
              {selectedFile ? (
                <HistoryEditor
                  key={JSON.stringify([activeCommit.oid, selectedFile, branchLabel])}
                  repo={repo}
                  file={selectedFile}
                  commit={activeCommit}
                  browsing={branchLabel}
                  local={rows.some((r) => r.name === branchLabel)}
                  actions={actions}
                  expanded={modalOpen}
                  expand={setModalOpen}
                  pending={diffLoading}
                  text={diffText}
                />
              ) : (
                <div className="diffEmpty">
                  <FileCode2 size={24} />
                  <p>单击或双击左侧变更文件查看代码差异</p>
                </div>
              )}
            </div>
          </div>
        </>
      )}

    </div>
  );
}
