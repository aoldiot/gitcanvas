import { useEffect, useMemo, useState } from "react";
import { invoke } from "../../lib/gitInvoke";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  FileCode2,
  Folder,
  Loader2,
  Rows3,
  X,
} from "lucide-react";
import { ago, type Commit } from "../../lib/data";
import { parseSideBySide } from "../../lib/diff";

type FileChange = { status: string; path: string };

function parseNameStatus(raw: string): FileChange[] {
  return raw
    .trimEnd()
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const parts = line.split("\t");
      const status = (parts[0] || "M")[0];
      const path = parts[parts.length - 1] || line;
      return { status, path };
    });
}

function splitPath(full: string) {
  const idx = full.lastIndexOf("/");
  if (idx < 0) return { name: full, dir: "(根目录)" };
  return { name: full.slice(idx + 1), dir: full.slice(0, idx) };
}

export function ReviewPreview({
  repo,
  summaryLabel,
  summaryTitle="全部变更文件",
  summaryBase,
  summaryTip,
  summaryFilesRaw,
  commits,
  pull,
}: {
  repo: string;
  summaryLabel: string;
  summaryTitle?:string;
  summaryBase: string;
  summaryTip: string;
  summaryFilesRaw?: string;
  commits: Commit[];
  pull?: { total: number; more: () => void; loading: boolean; conflicts: string[] };
}) {
  // null means summary header row (all changes); string means specific commit OID
  const [selectedOid, setSelectedOid] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState("");
  const [filesError, setFilesError] = useState("");
  const shown = commits.filter(c => [c.title, c.author, c.oid].some(v => v.toLowerCase().includes(query.toLowerCase())));
  const [files, setFiles] = useState<FileChange[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);
  const [collapsedDirs, setCollapsedDirs] = useState<Set<string>>(() => new Set());
  const [selectedFile, setSelectedFile] = useState<string | null>(null);

  // Side-by-side diff overlay state (opened on double-click of a file)
  const [diffFile, setDiffFile] = useState<string | null>(null);
  const [diffText, setDiffText] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffMode, setDiffMode] = useState<"split" | "unified">("split");

  useEffect(() => {
    let live = true;
    if (!repo) return;
    setFilesError("");
    if (selectedOid === null && summaryFilesRaw !== undefined) {
      setFiles(parseNameStatus(summaryFilesRaw));
      setFilesLoading(false);
      return;
    }
    const oid = selectedOid ?? summaryTip;
    const base = selectedOid === null ? summaryBase : "";
    if (!oid) {
      setFiles([]);
      return;
    }
    setFilesLoading(true);
    invoke<string>("commit_files", { path: repo, oid, base })
      .then((raw) => {
        if (live) setFiles(parseNameStatus(raw));
      })
      .catch((e) => {
        if (live) { setFiles([]); setFilesError(String(e)); }
      })
      .finally(() => {
        if (live) setFilesLoading(false);
      });
    return () => {
      live = false;
    };
  }, [repo, selectedOid, summaryBase, summaryTip, summaryFilesRaw]);

  const grouped = useMemo(() => {
    const map = new Map<string, FileChange[]>();
    for (const f of files) {
      if (!f.path.toLowerCase().includes(filter.toLowerCase())) continue;
      const { dir } = splitPath(f.path);
      const list = map.get(dir) ?? [];
      list.push(f);
      map.set(dir, list);
    }
    return [...map.entries()];
  }, [files, filter]);

  function openDiff(filePath: string) {
    if (!repo) return;
    const oid = selectedOid ?? summaryTip;
    const base = selectedOid === null ? summaryBase : "";
    setSelectedFile(filePath);
    setDiffFile(filePath);
    setDiffLoading(true);
    setDiffText("");
    invoke<string>("commit_file_diff", { path: repo, oid, base, file: filePath })
      .then((text) => setDiffText(text))
      .catch((e) => setDiffText("读取差异失败：" + String(e)))
      .finally(() => setDiffLoading(false));
  }

  const sideRows = useMemo(() => parseSideBySide(diffText), [diffText]);
  const activeCommit = selectedOid
    ? commits.find((c) => c.oid === selectedOid)
    : null;

  return (
    <div className="reviewWrap">
      <div className="reviewSplit">
        {/* Left: Summary Header + Commit List */}
        <div className="reviewCommits">
          <button
            className={"reviewSummaryRow " + (selectedOid === null ? "selected" : "")}
            onClick={() => setSelectedOid(null)}
          >
            <span>{summaryLabel}</span>
            <small className="badge synced">{pull?.total ?? commits.length} 个提交</small>
          </button>
          {pull && <input className="pullSearch" aria-label="搜索提交" placeholder="搜索已加载的提交、作者或 ID" value={query} onChange={e=>setQuery(e.target.value)} />}
          <div className="reviewCommitList">
            {shown.length ? (
              shown.map((c) => (
                <button
                  key={c.oid}
                  className={
                    "reviewCommitRow " + (selectedOid === c.oid ? "selected" : "")
                  }
                  onClick={() => setSelectedOid(c.oid)}
                  title={`${c.title}\n${c.oid} · ${c.author}`}
                >
                  <span className="rcTitle">{c.title}</span>
                  <footer>
                    <code>{c.oid.slice(0, 7)}</code> · {c.author} · {ago(c.time)}
                  </footer>
                </button>
              ))
            ) : (
              <p className="emptyDiff">{query ? "已加载的提交中没有匹配项" : pull?.loading ? "正在读取提交…" : pull?.total ? "提交清单暂不可用" : "暂无待包含的提交"}</p>
            )}
            {pull && commits.length < pull.total && <button className="pullMore" disabled={pull.loading} onClick={pull.more}>
              {pull.loading ? "正在加载…" : `继续加载 · ${commits.length} / ${pull.total}`}
            </button>}
          </div>
        </div>

        {/* Right: Directory-Grouped File Tree */}
        <div className="reviewFiles">
          <div className="reviewFilesHead">
            <span>
              {activeCommit
                ? `${activeCommit.oid.slice(0, 7)} 变更文件 (${files.length})`
                : `${summaryTitle} (${files.length})`}
            </span>
            <small className="dirHint">双击文件并排对比</small>
          </div>
          {pull && <input className="pullSearch" aria-label="搜索文件" placeholder="搜索文件路径" value={filter} onChange={e=>setFilter(e.target.value)} />}
          <div className="reviewFilesTree">
            {filesLoading ? (
              <div className="reviewLoading">
                <Loader2 size={15} className="spin" />
                <span>正在加载变更文件…</span>
              </div>
            ) : filesError ? <p className="emptyDiff" role="alert">读取文件失败 · {filesError}</p> : grouped.length ? (
              grouped.map(([dir, list]) => {
                const collapsed = collapsedDirs.has(dir);
                return (
                  <div key={dir} className="reviewDirBlock">
                    <button
                      className="reviewDirRow"
                      onClick={() =>
                        setCollapsedDirs((old) => {
                          const next = new Set(old);
                          if (next.has(dir)) next.delete(dir);
                          else next.add(dir);
                          return next;
                        })
                      }
                    >
                      {collapsed ? (
                        <ChevronRight size={13} />
                      ) : (
                        <ChevronDown size={13} />
                      )}
                      <Folder size={13} />
                      <span className="reviewDirName" title={dir}>
                        {dir}
                      </span>
                      <small>{list.length} 个文件</small>
                    </button>
                    {!collapsed &&
                      list.map((f) => {
                        const { name } = splitPath(f.path);
                        return (
                          <button
                            key={f.path}
                            className={
                              "reviewFileRow " +
                              (selectedFile === f.path ? "selected" : "")
                            }
                            onClick={() => setSelectedFile(f.path)}
                            onDoubleClick={() => openDiff(f.path)}
                            title={f.path + " · 双击查看代码对比"}
                          >
                            <code className={"st st-" + f.status}>
                              {f.status}
                            </code>
                            <FileCode2 size={13} />
                            <span>{name}</span>
                            {pull?.conflicts.includes(f.path) && <small className="reviewAlert">冲突</small>}
                          </button>
                        );
                      })}
                  </div>
                );
              })
            ) : (
              <p className="emptyDiff">{filter ? "没有匹配文件" : "没有文件变更"}</p>
            )}
          </div>
        </div>
      </div>

      {/* Double-Click Side-by-Side Diff Overlay */}
      {diffFile && (
        <div className="reviewDiffOverlay">
          <div className="diffHeader">
            <FileCode2 size={15} />
            <code title={diffFile}>{diffFile}</code>
            {diffLoading && <Loader2 size={14} className="spin" />}
            <div className="diffModeSwitch">
              <button
                className={diffMode === "split" ? "chosen" : ""}
                onClick={() => setDiffMode("split")}
              >
                <Columns2 size={13} />
                并排查看
              </button>
              <button
                className={diffMode === "unified" ? "chosen" : ""}
                onClick={() => setDiffMode("unified")}
              >
                <Rows3 size={13} />
                统一查看
              </button>
            </div>
            <button title="关闭对比" onClick={() => setDiffFile(null)}>
              <X size={15} />
            </button>
          </div>
          {diffMode === "split" ? (
            <div className="splitDiffWrap">
              <div className="splitDiffHead">
                <span>原版本</span>
                <span>变更后版本</span>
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
        </div>
      )}
    </div>
  );
}
