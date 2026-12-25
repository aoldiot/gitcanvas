import { useEffect, useMemo, useState, useRef } from "react";
import { ChevronDown, ChevronRight, FileCode2, X } from "lucide-react";
import { invoke } from "../../lib/gitInvoke";
import type { Branch } from "../../lib/data";
import { WorkDiff } from "../work/WorkDiff";
import "./branchFiles.css";

type Change = {
  status: string;
  path: string;
  previous: string | null;
  added: number | null;
  removed: number | null;
};
type Pair = { repo: string; from: Branch; to: Branch };
const labels: Record<string, string> = {
  M: "修改",
  A: "新增",
  D: "删除",
  R: "重命名",
  T: "类型变化",
  C: "复制",
};
const nameOf = (path: string) => path.slice(path.lastIndexOf("/") + 1);
const config =
  /^(?:(?:application|bootstrap)(?:-[^.]+)?\.(?:ya?ml|properties)|\.env(?:\..+)?|.*\.(?:ini|conf|cfg|properties))$/i;

function Counts({ added, removed }: Pick<Change, "added" | "removed">) {
  return added === null ? (
    <small>二进制</small>
  ) : (
    <span className="changeCounts">
      <b>+{added}</b> <b>−{removed}</b>
    </span>
  );
}

function Patch({
  repo,
  from,
  to,
  file,
  ignoreSpace,
  close,
}: Pair & { file: Change; ignoreSpace: boolean; close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState<string | null>(null);
  const [split, setSplit] = useState(true);
  useEffect(() => {
    let live = true;
    const el = dialog.current!;
    el.showModal();
    invoke<string>("branch_patch", {
      path: repo,
      base: from.oid,
      target: to.oid,
      ignoreSpace,
      file: file.path,
      previous: file.previous,
    })
      .then((t) => {
        if (live) setText(t || "无文本差异");
      })
      .catch((e) => {
        if (live) setText("读取差异失败：" + String(e));
      });
    return () => {
      live = false;
      el.close();
    };
  }, [repo, from.oid, to.oid, file, ignoreSpace]);
  const canSplit = !!text?.includes("\n@@ ");
  return (
    <dialog className="stDiffDialog" ref={dialog} onCancel={close}>
      <div className="netTitle">
        <span title={file.path}>{file.path}</span>
        {canSplit && (
          <button onClick={() => setSplit(!split)}>
            {split ? "统一查看" : "并排查看"}
          </button>
        )}
        <button aria-label="关闭对比" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {text === null ? (
        <p className="emptyDiff">读取中…</p>
      ) : (
        <WorkDiff
          key={String(split)}
          text={text}
          staged={false}
          pending={false}
          split={canSplit && split}
          labels={[from.name, to.name]}
        />
      )}
    </dialog>
  );
}

export function BranchFiles(props: Pair) {
  const { repo, from, to } = props;
  const [files, setFiles] = useState<Change[] | null>(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const [hide, setHide] = useState(false);
  const [ignoreSpace, setSpace] = useState(false);
  const [selected, select] = useState<Change | null>(null);
  const [expanded, setExpanded] = useState(new Set<string>());
  useEffect(() => {
    let live = true;
    setFiles(null);
    setError("");
    invoke<Change[]>("branch_files", {
      path: repo,
      base: from.oid,
      target: to.oid,
      ignoreSpace,
    })
      .then((data) => {
        if (live) setFiles(data);
      })
      .catch((e) => {
        if (live) setError(String(e));
      });
    return () => {
      live = false;
    };
  }, [repo, from.oid, to.oid, ignoreSpace]);

  const { groups, count, added, removed } = useMemo(() => {
    const groups = new Map<string, Change[]>();
    let count = 0,
      added = 0,
      removed = 0;
    const q = query.trim().toLowerCase();
    for (const f of files ?? []) {
      const name = nameOf(f.path);
      if (hide && config.test(name)) continue;
      if (![f.path, f.previous ?? ""].some((p) => p.toLowerCase().includes(q)))
        continue;
      const group = groups.get(name) ?? [];
      group.push(f);
      groups.set(name, group);
      count++;
      added += f.added ?? 0;
      removed += f.removed ?? 0;
    }
    return {
      groups: [...groups].sort((a, b) => a[1].length - b[1].length),
      count,
      added,
      removed,
    };
  }, [files, hide, query]);
  function row(f: Change) {
    const dir = f.path.slice(0, f.path.lastIndexOf("/") + 1);
    return (
      <button
        key={f.path}
        className="netRow"
        title={f.path}
        onClick={() => select(f)}
      >
        <FileCode2 size={15} />
        <span>
          <b>{nameOf(f.path)}</b>
          <small>
            {labels[f.status] ?? f.status} · {f.previous ?? (dir || "根目录")}
          </small>
        </span>
        <Counts {...f} />
      </button>
    );
  }
  return (
    <div className="netFiles">
      <div className="netFilters">
        <input
          type="search"
          aria-label="搜索文件名或路径"
          placeholder="搜索文件名或路径"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div>
          <label title="bootstrap、application、.env、properties、ini、conf 和 cfg 文件">
            <input
              type="checkbox"
              checked={hide}
              onChange={(e) => setHide(e.target.checked)}
            />
            隐藏配置文件
          </label>
          <label>
            <input
              type="checkbox"
              checked={ignoreSpace}
              onChange={(e) => setSpace(e.target.checked)}
            />
            忽略空白
          </label>
        </div>
        {files && (
          <div>
            <b>
              {hide || ignoreSpace || query ? "筛选后 " : ""}
              {count} 个文件差异
            </b>
            <Counts added={added} removed={removed} />
          </div>
        )}
      </div>
      {error ? (
        <p className="emptyDiff">读取失败：{error}</p>
      ) : !files ? (
        <p className="emptyDiff">对比中…</p>
      ) : !count ? (
        <p className="emptyDiff">
          {ignoreSpace || hide || query
            ? "当前筛选下没有差异"
            : "两个分支文件内容相同"}
        </p>
      ) : (
        groups.map(([name, items]) => {
          if (items.length === 1) return row(items[0]);
          const open = expanded.has(name);
          return (
            <div key={"group:" + name}>
              <button
                className="netRow"
                aria-expanded={open}
                onClick={() => {
                  const next = new Set(expanded);
                  if (open) next.delete(name);
                  else next.add(name);
                  setExpanded(next);
                }}
              >
                {open ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                <span>
                  <b>
                    {name} · {items.length}
                  </b>
                  <small>同名文件</small>
                </span>
                <Counts
                  added={
                    items.some((f) => f.added === null)
                      ? null
                      : items.reduce((s, f) => s + (f.added ?? 0), 0)
                  }
                  removed={items.reduce((s, f) => s + (f.removed ?? 0), 0)}
                />
              </button>
              {open && items.map(row)}
            </div>
          );
        })
      )}
      {selected && (
        <Patch
          {...props}
          file={selected}
          ignoreSpace={ignoreSpace}
          close={() => select(null)}
        />
      )}
    </div>
  );
}
