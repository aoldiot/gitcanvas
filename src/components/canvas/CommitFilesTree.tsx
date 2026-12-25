import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  FileCode2,
  Folder,
  FolderOpen,
  Loader2,
  Rows3,
  X,
} from "lucide-react";
import type { Commit } from "../../lib/data";
import { WorkDiff } from "../work/WorkDiff";

type ChangedFile = {
  status: string;
  path: string;
  name: string;
};

type TreeNode = {
  key: string;
  name: string;
  kind: "dir" | "file";
  file?: ChangedFile;
  children: TreeNode[];
};

function parseChangedFiles(raw: string): ChangedFile[] {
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
      };
    })
    .filter((f) => f.path);
}

function buildFileTree(files: ChangedFile[]): TreeNode[] {
  type MutableDir = {
    name: string;
    path: string;
    dirs: Map<string, MutableDir>;
    files: ChangedFile[];
  };
  const root: MutableDir = { name: "", path: "", dirs: new Map(), files: [] };
  for (const f of files) {
    const segs = f.path.split("/").filter(Boolean);
    let cur = root;
    for (let i = 0; i < segs.length - 1; i++) {
      const seg = segs[i];
      const nextPath = cur.path ? `${cur.path}/${seg}` : seg;
      let child = cur.dirs.get(seg);
      if (!child) {
        child = { name: seg, path: nextPath, dirs: new Map(), files: [] };
        cur.dirs.set(seg, child);
      }
      cur = child;
    }
    cur.files.push(f);
  }

  function toNodes(dir: MutableDir): TreeNode[] {
    const dirNodes: TreeNode[] = [];
    const sortedDirs = [...dir.dirs.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
    for (let d of sortedDirs) {
      // Compact single-child directory chains (e.g. src/main/java) for compact sidebar readability.
      let label = d.name;
      while (d.files.length === 0 && d.dirs.size === 1) {
        const only = [...d.dirs.values()][0];
        label += "/" + only.name;
        d = only;
      }
      dirNodes.push({
        key: "dir:" + d.path,
        name: label,
        kind: "dir",
        children: toNodes(d),
      });
    }
    const fileNodes: TreeNode[] = [...dir.files]
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((f) => ({
        key: "file:" + f.path,
        name: f.name,
        kind: "file",
        file: f,
        children: [],
      }));
    return [...dirNodes, ...fileNodes];
  }

  return toNodes(root);
}

export function CommitFilesTree({
  repo,
  commit,
}: {
  repo: string;
  commit: Commit;
}) {
  const [files, setFiles] = useState<ChangedFile[]>([]);
  const [loading, setLoading] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const [selectedPath, setSelectedPath] = useState("");
  const [modalPath, setModalPath] = useState("");
  const [modalMode, setModalMode] = useState<"split" | "unified">("split");
  const [diffText, setDiffText] = useState("");
  const [diffLoading, setDiffLoading] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (modalPath && !el.open) el.showModal();
    else if (!modalPath && el.open) el.close();
  }, [modalPath]);

  useEffect(() => {
    if (!repo || !commit?.oid) {
      setFiles([]);
      setSelectedPath("");
      return;
    }
    let live = true;
    setLoading(true);
    setFiles([]);
    setSelectedPath("");
    setCollapsed(new Set());
    invoke<string>("commit_files", {
      path: repo,
      oid: commit.oid,
      base: "",
    })
      .then((raw) => {
        if (!live) return;
        setFiles(parseChangedFiles(raw));
      })
      .catch(() => {
        if (live) setFiles([]);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [repo, commit?.oid]);

  useEffect(() => {
    if (!repo || !commit?.oid || !modalPath) {
      setDiffText("");
      return;
    }
    let live = true;
    setDiffLoading(true);
    setDiffText("");
    invoke<string>("commit_file_diff", {
      path: repo,
      oid: commit.oid,
      base: "",
      file: modalPath,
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
  }, [repo, commit?.oid, modalPath]);

  const tree = useMemo(() => buildFileTree(files), [files]);

  function toggleDir(key: string) {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function renderNodes(nodes: TreeNode[], depth: number) {
    return nodes.map((node) => {
      if (node.kind === "dir") {
        const isClosed = collapsed.has(node.key);
        return (
          <div key={node.key} className="cftGroup">
            <button
              type="button"
              className="cftRow cftDir"
              style={{ paddingLeft: 8 + depth * 14 }}
              onClick={() => toggleDir(node.key)}
              title={node.name}
            >
              {isClosed ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
              {isClosed ? <Folder size={13} /> : <FolderOpen size={13} />}
              <span className="cftName">{node.name}</span>
            </button>
            {!isClosed && renderNodes(node.children, depth + 1)}
          </div>
        );
      }
      const f = node.file!;
      return (
        <button
          key={node.key}
          type="button"
          className={
            "cftRow cftFile " + (selectedPath === f.path ? "active" : "")
          }
          style={{ paddingLeft: 10 + depth * 14 }}
          title={`${f.path} · 双击对比代码`}
          onClick={() => setSelectedPath(f.path)}
          onDoubleClick={() => {
            setSelectedPath(f.path);
            setModalPath(f.path);
          }}
        >
          <code className={"st st-" + f.status}>{f.status}</code>
          <FileCode2 size={13} className="cftFileIcon" />
          <span className="cftName">{f.name}</span>
        </button>
      );
    });
  }

  return (
    <div className="commitFilesBox">
      <div className="commitFilesHead">
        <span>提交的文件 ({files.length})</span>
        {loading ? (
          <Loader2 size={12} className="spin" />
        ) : (
          <small>双击对比代码</small>
        )}
      </div>
      <div className="commitFilesScroll">
        {loading && files.length === 0 ? (
          <p className="commitFilesEmpty">正在读取变更文件…</p>
        ) : files.length === 0 ? (
          <p className="commitFilesEmpty">此提交没有文件变更</p>
        ) : (
          renderNodes(tree, 0)
        )}
      </div>

      <dialog
        ref={dialogRef}
        className="stDiffDialog"
        onCancel={(e) => {
          e.preventDefault();
          setModalPath("");
        }}
      >
        {modalPath && (
          <>
            <div className="diffHeader">
              <FileCode2 size={15} />
              <code title={modalPath}>{modalPath}</code>
              <small className="badge base">{commit.oid.slice(0, 8)}</small>
              {diffLoading && <Loader2 size={14} className="spin" />}
              <div className="diffModeSwitch">
                <button
                  type="button"
                  className={modalMode === "split" ? "chosen" : ""}
                  onClick={() => setModalMode("split")}
                  title="双栏并排对比"
                >
                  <Columns2 size={13} />
                  双栏对比
                </button>
                <button
                  type="button"
                  className={modalMode === "unified" ? "chosen" : ""}
                  onClick={() => setModalMode("unified")}
                  title="单栏统一对比"
                >
                  <Rows3 size={13} />
                  单栏对比
                </button>
              </div>
              <button
                type="button"
                title="关闭 (Esc)"
                onClick={() => setModalPath("")}
              >
                <X size={15} />
              </button>
            </div>
            <div className="stDiffDialogBody">
              <WorkDiff
                key={"cft:" + commit.oid + ":" + modalPath}
                split={modalMode === "split"}
                staged={false}
                pending={diffLoading}
                text={diffText}
              />
            </div>
          </>
        )}
      </dialog>
    </div>
  );
}
