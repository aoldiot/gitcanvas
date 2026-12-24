import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Columns2,
  Copy,
  FileCode2,
  GitBranch,
  Loader2,
  Rows3,
  Tag,
} from "lucide-react";
import { ago, type Branch, type Commit } from "./data";
import type { RemoteBranch } from "./Remote";
import { WorkDiff } from "./WorkDiff";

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
  const [diffMode, setDiffMode] = useState<"unified" | "split">("unified");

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
    <div className="stHistory">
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
                  onClick={() => onSelect(index)}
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
        <div className="stDetailSplit">
          <div className="stDetailLeft">
            <div className="stFilesBox">
              <div className="stSubHead">
                <span>变更文件 ({files.length})</span>
                {filesLoading && <Loader2 size={12} className="spin" />}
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
                      title={f.path}
                    >
                      <code className={"st st-" + f.status}>{f.status}</code>
                      <span className="workFileName">{f.name}</span>
                      {f.dir && <small className="dirHint">{f.dir}</small>}
                    </button>
                  ))
                )}
              </div>
            </div>
            <div className="stCommitMeta">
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

          <div className="stDetailRight">
            {selectedFile ? (
              <>
                <div className="diffHeader">
                  <FileCode2 size={14} />
                  <code title={selectedFile}>{selectedFile}</code>
                  {diffLoading && <Loader2 size={13} className="spin" />}
                  <div className="diffModeSwitch">
                    <button
                      type="button"
                      className={diffMode === "unified" ? "chosen" : ""}
                      onClick={() => setDiffMode("unified")}
                      title="统一视图"
                    >
                      <Rows3 size={13} />
                      统一
                    </button>
                    <button
                      type="button"
                      className={diffMode === "split" ? "chosen" : ""}
                      onClick={() => setDiffMode("split")}
                      title="并排视图"
                    >
                      <Columns2 size={13} />
                      并排
                    </button>
                  </div>
                </div>
                <WorkDiff
                  key={activeCommit.oid + ":" + selectedFile}
                  split={diffMode === "split"}
                  staged={false}
                  pending={diffLoading}
                  text={diffText}
                />
              </>
            ) : (
              <div className="diffEmpty">
                <FileCode2 size={24} />
                <p>选择左侧变更文件查看代码差异</p>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
