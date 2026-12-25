import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
  ChevronRight,
  ChevronDown,
  FileCode2,
  Folder,
  FolderOpen,
  FilePlus,
  FolderPlus,
  RefreshCw,
  Search,
  X,
  Save,
  GitCompareArrows,
  ExternalLink,
  WrapText,
  Map as MapIcon,
  Pencil,
  Trash2,
  Copy,
  ChevronsDownUp,
  Code2,
} from "lucide-react";
import { invoke } from "../../lib/gitInvoke";
import { workFiles } from "../../lib/workModel";
import type { WorkSnapshot } from "../work/WorkView";
import { ContextMenu, type ContextMenuState } from "../common/ContextMenu";
import { MonacoEditor, type CursorPos } from "./MonacoEditor";
import { detectLanguage } from "./monacoSetup";

type DirEntryItem = {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
};

type FileContentResp = {
  path: string;
  content: string;
  size: number;
  binary: boolean;
  tooLarge: boolean;
};

type OpenTab = {
  path: string;
  name: string;
  content: string;
  savedContent: string;
  headContent?: string;
  binary: boolean;
  tooLarge: boolean;
  size: number;
  loading?: boolean;
  error?: string;
};

type Props = {
  repo: string;
  workSnap?: WorkSnapshot;
  onSaved: () => void;
  notify: (msg: string) => void;
};

const STORAGE_TREE_W = "gitcanvas.ide.treeW";

function clamp(n: number, min: number, max: number) {
  return Math.max(min, Math.min(max, n));
}

function fileName(p: string) {
  return p.split("/").pop() ?? p;
}

function parentDir(p: string) {
  const i = p.lastIndexOf("/");
  return i < 0 ? "" : p.slice(0, i);
}

function formatBytes(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

export function IdeView({ repo, workSnap, onSaved, notify }: Props) {
  const [treeW, setTreeW] = useState<number>(() => {
    const raw = Number(localStorage.getItem(STORAGE_TREE_W));
    return Number.isFinite(raw) && raw >= 180 ? clamp(raw, 180, 480) : 250;
  });

  const [dirMap, setDirMap] = useState<Record<string, DirEntryItem[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({ "": true });
  const [loadingDir, setLoadingDir] = useState<Record<string, boolean>>({});
  const [selectedPath, setSelectedPath] = useState<string>("");

  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);

  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activePath, setActivePath] = useState<string>("");
  const [diffMode, setDiffMode] = useState(false);
  const [wordWrap, setWordWrap] = useState(false);
  const [minimap, setMinimap] = useState(true);
  const [cursor, setCursor] = useState<CursorPos>({ line: 1, column: 1 });
  const [saving, setSaving] = useState(false);

  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const [promptBox, setPromptBox] = useState<{
    kind: "new-file" | "new-dir" | "rename";
    baseDir: string;
    oldPath?: string;
    value: string;
  } | null>(null);

  const activePathRef = useRef(activePath);
  activePathRef.current = activePath;

  const gitStatusMap = useMemo(() => {
    const map = new Map<string, string>();
    const dirs = new Set<string>();
    const list = workFiles(workSnap?.files ?? "");
    for (const f of list) {
      const code = f.untracked
        ? "?"
        : f.staged
          ? f.indexCode
          : f.workCode || "M";
      map.set(f.path, code);
      let cur = parentDir(f.path);
      while (cur) {
        dirs.add(cur);
        cur = parentDir(cur);
      }
    }
    return { files: map, dirs };
  }, [workSnap]);

  const loadDir = useCallback(
    async (relPath: string) => {
      setLoadingDir((prev) => ({ ...prev, [relPath]: true }));
      try {
        const items = await invoke<DirEntryItem[]>("list_dir", {
          path: repo,
          relPath,
        });
        setDirMap((prev) => ({ ...prev, [relPath]: items }));
      } catch (e) {
        notify(`读取目录失败：${String(e)}`);
      } finally {
        setLoadingDir((prev) => ({ ...prev, [relPath]: false }));
      }
    },
    [repo, notify],
  );

  // Reset state when switching repository
  useEffect(() => {
    setDirMap({});
    setExpanded({ "": true });
    setSelectedPath("");
    setTabs([]);
    setActivePath("");
    setDiffMode(false);
    setSearch("");
    setSearchResults([]);
    void loadDir("");
  }, [repo, loadDir]);

  // Debounced quick file search
  useEffect(() => {
    const q = search.trim();
    if (!q) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    let alive = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      invoke<string[]>("search_repo_files", { path: repo, query: q, limit: 80 })
        .then((res) => {
          if (alive) setSearchResults(res);
        })
        .catch(() => {
          if (alive) setSearchResults([]);
        })
        .finally(() => {
          if (alive) setSearching(false);
        });
    }, 150);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [repo, search]);

  const openFile = useCallback(
    async (relPath: string) => {
      setSelectedPath(relPath);
      const existing = tabs.find((t) => t.path === relPath);
      if (existing) {
        setActivePath(relPath);
        return;
      }
      const placeholder: OpenTab = {
        path: relPath,
        name: fileName(relPath),
        content: "",
        savedContent: "",
        binary: false,
        tooLarge: false,
        size: 0,
        loading: true,
      };
      setTabs((prev) => [...prev, placeholder]);
      setActivePath(relPath);

      try {
        const resp = await invoke<FileContentResp>("read_repo_file", {
          path: repo,
          relPath,
        });
        setTabs((prev) =>
          prev.map((t) =>
            t.path === relPath
              ? {
                  ...t,
                  content: resp.content,
                  savedContent: resp.content,
                  binary: resp.binary,
                  tooLarge: resp.tooLarge,
                  size: resp.size,
                  loading: false,
                }
              : t,
          ),
        );
      } catch (e) {
        setTabs((prev) =>
          prev.map((t) =>
            t.path === relPath
              ? { ...t, loading: false, error: String(e) }
              : t,
          ),
        );
      }
    },
    [repo, tabs],
  );

  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activePath),
    [tabs, activePath],
  );

  // Load HEAD version when diffMode is turned on
  useEffect(() => {
    if (!diffMode || !activeTab || activeTab.binary || activeTab.tooLarge) return;
    if (activeTab.headContent !== undefined) return;
    let alive = true;
    invoke<string>("read_head_file", { path: repo, relPath: activeTab.path })
      .then((headText) => {
        if (!alive) return;
        setTabs((prev) =>
          prev.map((t) =>
            t.path === activeTab.path ? { ...t, headContent: headText } : t,
          ),
        );
      })
      .catch(() => {
        if (!alive) return;
        setTabs((prev) =>
          prev.map((t) =>
            t.path === activeTab.path ? { ...t, headContent: "" } : t,
          ),
        );
      });
    return () => {
      alive = false;
    };
  }, [diffMode, activeTab, repo]);

  const handleSave = useCallback(
    async (targetPath?: string) => {
      const p = targetPath ?? activePathRef.current;
      const tab = tabs.find((t) => t.path === p);
      if (!tab || tab.binary || tab.tooLarge || tab.loading) return;
      if (tab.content === tab.savedContent) return;
      setSaving(true);
      try {
        await invoke("write_repo_file", {
          path: repo,
          relPath: tab.path,
          content: tab.content,
        });
        setTabs((prev) =>
          prev.map((t) =>
            t.path === tab.path ? { ...t, savedContent: tab.content } : t,
          ),
        );
        notify(`已保存 ${tab.path}`);
        onSaved();
      } catch (e) {
        notify(`保存失败：${String(e)}`);
      } finally {
        setSaving(false);
      }
    },
    [tabs, repo, notify, onSaved],
  );

  const closeTab = useCallback(
    (relPath: string) => {
      const tab = tabs.find((t) => t.path === relPath);
      if (tab && tab.content !== tab.savedContent) {
        const ok = window.confirm(
          `文件 ${tab.name} 尚未保存，确定放弃修改并关闭标签页吗？`,
        );
        if (!ok) return;
      }
      setTabs((prev) => {
        const idx = prev.findIndex((t) => t.path === relPath);
        const next = prev.filter((t) => t.path !== relPath);
        if (activePathRef.current === relPath) {
          const fallback = next[idx] ?? next[idx - 1];
          setActivePath(fallback?.path ?? "");
        }
        return next;
      });
    },
    [tabs],
  );

  const toggleDir = useCallback(
    (relPath: string) => {
      setSelectedPath(relPath);
      setExpanded((prev) => {
        const nextOpen = !prev[relPath];
        if (nextOpen && !dirMap[relPath]) {
          void loadDir(relPath);
        }
        return { ...prev, [relPath]: nextOpen };
      });
    },
    [dirMap, loadDir],
  );

  const refreshTree = useCallback(async () => {
    const openDirs = Object.entries(expanded)
      .filter(([, isOpen]) => isOpen)
      .map(([p]) => p);
    if (!openDirs.includes("")) openDirs.unshift("");
    await Promise.all(openDirs.map((d) => loadDir(d)));
  }, [expanded, loadDir]);

  const openExternal = useCallback(
    async (relPath?: string, line?: number) => {
      try {
        const editorName = await invoke<string>("open_in_external_editor", {
          path: repo,
          relPath: relPath || null,
          line: line || null,
        });
        notify(`已在 ${editorName} 中打开`);
      } catch (e) {
        notify(String(e));
      }
    },
    [repo, notify],
  );

  const submitPrompt = async () => {
    if (!promptBox) return;
    const raw = promptBox.value.trim().replace(/^\/+|\/+$/g, "");
    if (!raw) {
      setPromptBox(null);
      return;
    }
    try {
      if (promptBox.kind === "new-file" || promptBox.kind === "new-dir") {
        const target = promptBox.baseDir ? `${promptBox.baseDir}/${raw}` : raw;
        const isDir = promptBox.kind === "new-dir";
        await invoke("create_repo_entry", {
          path: repo,
          relPath: target,
          isDir,
        });
        await loadDir(promptBox.baseDir);
        setExpanded((prev) => ({ ...prev, [promptBox.baseDir]: true }));
        if (!isDir) {
          void openFile(target);
        }
        onSaved();
      } else if (promptBox.kind === "rename" && promptBox.oldPath) {
        const newPath = promptBox.baseDir ? `${promptBox.baseDir}/${raw}` : raw;
        if (newPath !== promptBox.oldPath) {
          await invoke("rename_repo_entry", {
            path: repo,
            oldPath: promptBox.oldPath,
            newPath,
          });
          setTabs((prev) =>
            prev.map((t) =>
              t.path === promptBox.oldPath
                ? { ...t, path: newPath, name: fileName(newPath) }
                : t,
            ),
          );
          if (activePath === promptBox.oldPath) setActivePath(newPath);
          await refreshTree();
          onSaved();
        }
      }
      setPromptBox(null);
    } catch (e) {
      notify(String(e));
    }
  };

  const handleDelete = async (item: DirEntryItem) => {
    const ok = window.confirm(
      `确定删除${item.isDir ? "文件夹" : "文件"}「${item.path}」吗？此操作会直接从磁盘删除。`,
    );
    if (!ok) return;
    try {
      await invoke("delete_repo_entry", { path: repo, relPath: item.path });
      setTabs((prev) => {
        const next = prev.filter(
          (t) => t.path !== item.path && !t.path.startsWith(`${item.path}/`),
        );
        if (
          activePath === item.path ||
          activePath.startsWith(`${item.path}/`)
        ) {
          setActivePath(next[0]?.path ?? "");
        }
        return next;
      });
      await loadDir(parentDir(item.path));
      onSaved();
    } catch (e) {
      notify(String(e));
    }
  };

  const startResizeTree = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = treeW;
    const onMove = (ev: PointerEvent) => {
      const next = clamp(startW + (ev.clientX - startX), 180, 480);
      setTreeW(next);
      localStorage.setItem(STORAGE_TREE_W, String(Math.round(next)));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const openTreeMenu = (e: React.MouseEvent, item: DirEntryItem) => {
    e.preventDefault();
    const targetDir = item.isDir ? item.path : parentDir(item.path);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: "新建文件",
          icon: <FilePlus size={14} />,
          onClick: () =>
            setPromptBox({ kind: "new-file", baseDir: targetDir, value: "" }),
        },
        {
          label: "新建文件夹",
          icon: <FolderPlus size={14} />,
          onClick: () =>
            setPromptBox({ kind: "new-dir", baseDir: targetDir, value: "" }),
        },
        { divider: true },
        {
          label: "重命名",
          icon: <Pencil size={14} />,
          onClick: () =>
            setPromptBox({
              kind: "rename",
              baseDir: parentDir(item.path),
              oldPath: item.path,
              value: item.name,
            }),
        },
        {
          label: "复制相对路径",
          icon: <Copy size={14} />,
          onClick: () => {
            void navigator.clipboard.writeText(item.path);
            notify(`已复制路径：${item.path}`);
          },
        },
        {
          label: "在外部编辑器中打开",
          icon: <ExternalLink size={14} />,
          onClick: () => void openExternal(item.isDir ? undefined : item.path),
        },
        { divider: true },
        {
          label: "删除",
          icon: <Trash2 size={14} />,
          danger: true,
          onClick: () => void handleDelete(item),
        },
      ],
    });
  };

  const renderDir = (relPath: string, depth: number) => {
    const items = dirMap[relPath] ?? [];
    return items.map((item) => {
      const isOpen = !!expanded[item.path];
      const isActive =
        item.path === activePath || item.path === selectedPath;
      const statusCode = item.isDir
        ? undefined
        : gitStatusMap.files.get(item.path);
      const dirModified = item.isDir && gitStatusMap.dirs.has(item.path);
      const statusCls =
        statusCode === "?" || statusCode === "A"
          ? "added"
          : statusCode === "D"
            ? "deleted"
            : statusCode
              ? "modified"
              : "";

      return (
        <div key={item.path}>
          <button
            className={
              "ideTreeRow " +
              (isActive ? "active " : "") +
              (statusCls ? `st-${statusCls}` : "")
            }
            style={{ paddingLeft: 10 + depth * 14 }}
            title={item.path}
            onClick={() =>
              item.isDir ? toggleDir(item.path) : void openFile(item.path)
            }
            onContextMenu={(e) => openTreeMenu(e, item)}
          >
            {item.isDir ? (
              <>
                {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                {isOpen ? (
                  <FolderOpen size={14} className="ideFolderIcon" />
                ) : (
                  <Folder size={14} className="ideFolderIcon" />
                )}
              </>
            ) : (
              <>
                <span className="ideTreeSpacer" />
                <FileCode2 size={14} className="ideFileIcon" />
              </>
            )}
            <span className="ideTreeName">{item.name}</span>
            {statusCode && (
              <span className={`ideGitBadge ${statusCls}`}>{statusCode}</span>
            )}
            {!statusCode && dirModified && <span className="ideDirDot" />}
          </button>
          {item.isDir && isOpen && (
            <div>
              {loadingDir[item.path] && !(dirMap[item.path]?.length) ? (
                <div
                  className="ideTreeHint"
                  style={{ paddingLeft: 26 + depth * 14 }}
                >
                  读取中…
                </div>
              ) : (
                renderDir(item.path, depth + 1)
              )}
            </div>
          )}
        </div>
      );
    });
  };

  const dirty = !!activeTab && activeTab.content !== activeTab.savedContent;
  const activeLang = activeTab ? detectLanguage(activeTab.path) : "";

  return (
    <article className="ideView">
      <div className="ideSidebar" style={{ width: treeW }}>
        <div className="ideSideHeader">
          <span>资源管理器</span>
          <div className="ideSideActions">
            <button
              title="新建文件"
              onClick={() =>
                setPromptBox({ kind: "new-file", baseDir: "", value: "" })
              }
            >
              <FilePlus size={14} />
            </button>
            <button
              title="新建文件夹"
              onClick={() =>
                setPromptBox({ kind: "new-dir", baseDir: "", value: "" })
              }
            >
              <FolderPlus size={14} />
            </button>
            <button
              title="折叠全部"
              onClick={() => setExpanded({ "": true })}
            >
              <ChevronsDownUp size={14} />
            </button>
            <button title="刷新目录树" onClick={() => void refreshTree()}>
              <RefreshCw size={14} />
            </button>
          </div>
        </div>
        <div className="ideSearchBox">
          <Search size={13} />
          <input
            placeholder="搜索文件路径…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              className="ideSearchClear"
              title="清空搜索"
              onClick={() => setSearch("")}
            >
              <X size={12} />
            </button>
          )}
        </div>
        {promptBox && (
          <div className="idePromptBar">
            <span className="idePromptTitle">
              {promptBox.kind === "new-file"
                ? `新建文件${promptBox.baseDir ? ` (${promptBox.baseDir}/)` : ""}`
                : promptBox.kind === "new-dir"
                  ? `新建文件夹${promptBox.baseDir ? ` (${promptBox.baseDir}/)` : ""}`
                  : "重命名"}
            </span>
            <input
              autoFocus
              value={promptBox.value}
              placeholder="输入名称后按回车"
              onChange={(e) =>
                setPromptBox({ ...promptBox, value: e.target.value })
              }
              onKeyDown={(e) => {
                if (e.key === "Enter") void submitPrompt();
                if (e.key === "Escape") setPromptBox(null);
              }}
            />
            <div className="idePromptBtns">
              <button onClick={() => setPromptBox(null)}>取消</button>
              <button className="primary" onClick={() => void submitPrompt()}>
                确定
              </button>
            </div>
          </div>
        )}
        <div className="ideTreeScroll">
          {search.trim() ? (
            searching ? (
              <div className="ideTreeHint">搜索中…</div>
            ) : searchResults.length === 0 ? (
              <div className="ideTreeHint">未找到匹配文件</div>
            ) : (
              searchResults.map((p) => {
                const st = gitStatusMap.files.get(p);
                return (
                  <button
                    key={p}
                    className={
                      "ideTreeRow ideSearchRow " +
                      (p === activePath ? "active" : "")
                    }
                    title={p}
                    onClick={() => void openFile(p)}
                  >
                    <FileCode2 size={14} className="ideFileIcon" />
                    <div className="ideSearchMeta">
                      <span className="ideTreeName">{fileName(p)}</span>
                      <small>{parentDir(p) || "/"}</small>
                    </div>
                    {st && <span className="ideGitBadge modified">{st}</span>}
                  </button>
                );
              })
            )
          ) : loadingDir[""] && !(dirMap[""]?.length) ? (
            <div className="ideTreeHint">正在加载目录…</div>
          ) : (
            renderDir("", 0)
          )}
        </div>
      </div>

      <div
        className="resizer"
        title="拖动调整文件树宽度"
        onPointerDown={startResizeTree}
      />

      <div className="ideMain">
        <div className="ideTabBar">
          <div className="ideTabs">
            {tabs.map((tab) => {
              const isDirty = tab.content !== tab.savedContent;
              const isActive = tab.path === activePath;
              return (
                <div
                  key={tab.path}
                  className={"ideTab " + (isActive ? "active" : "")}
                  title={tab.path}
                  onClick={() => setActivePath(tab.path)}
                  onMouseDown={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      closeTab(tab.path);
                    }
                  }}
                >
                  <FileCode2 size={13} />
                  <span className="ideTabName">{tab.name}</span>
                  {isDirty && <span className="ideDirtyDot" title="未保存" />}
                  <button
                    className="ideTabClose"
                    title="关闭标签页"
                    onClick={(e) => {
                      e.stopPropagation();
                      closeTab(tab.path);
                    }}
                  >
                    <X size={12} />
                  </button>
                </div>
              );
            })}
          </div>
          <div className="ideTopActions">
            <button
              title="在外部本地编辑器打开（VS Code / Cursor / Zed / IDEA）"
              onClick={() =>
                void openExternal(activeTab?.path, activeTab ? cursor.line : undefined)
              }
            >
              <ExternalLink size={14} />
              外部打开
            </button>
          </div>
        </div>

        {activeTab ? (
          <>
            <div className="ideActionBar">
              <span className="ideBreadcrumb" title={activeTab.path}>
                {activeTab.path}
              </span>
              <div className="ideEditorTools">
                <button
                  className={dirty ? "primary" : ""}
                  disabled={!dirty || saving || activeTab.binary || activeTab.tooLarge}
                  title="保存文件 (⌘S / Ctrl+S)"
                  onClick={() => void handleSave(activeTab.path)}
                >
                  <Save size={13} />
                  {saving ? "保存中…" : "保存"}
                </button>
                <button
                  className={diffMode ? "active" : ""}
                  disabled={activeTab.binary || activeTab.tooLarge}
                  title="与 HEAD 版本进行双栏代码对比"
                  onClick={() => setDiffMode((v) => !v)}
                >
                  <GitCompareArrows size={13} />
                  对比 HEAD
                </button>
                <button
                  className={wordWrap ? "active" : ""}
                  title="切换自动换行"
                  onClick={() => setWordWrap((v) => !v)}
                >
                  <WrapText size={13} />
                </button>
                <button
                  className={minimap ? "active" : ""}
                  title="显示/隐藏右侧缩略图"
                  onClick={() => setMinimap((v) => !v)}
                >
                  <MapIcon size={13} />
                </button>
              </div>
            </div>

            <div className="ideEditorBody">
              {activeTab.loading ? (
                <div className="ideEmpty">正在读取文件…</div>
              ) : activeTab.error ? (
                <div className="ideEmpty">读取失败：{activeTab.error}</div>
              ) : activeTab.binary ? (
                <div className="ideEmpty">
                  <p>该文件为二进制文件（{formatBytes(activeTab.size)}），无法在文本编辑器中显示。</p>
                  <button onClick={() => void openExternal(activeTab.path)}>
                    <ExternalLink size={14} /> 在外部应用中打开
                  </button>
                </div>
              ) : activeTab.tooLarge ? (
                <div className="ideEmpty">
                  <p>文件体积超过 2 MB（{formatBytes(activeTab.size)}），为避免卡顿已跳过内置编辑。</p>
                  <button onClick={() => void openExternal(activeTab.path)}>
                    <ExternalLink size={14} /> 在外部编辑器中打开
                  </button>
                </div>
              ) : (
                <MonacoEditor
                  path={activeTab.path}
                  value={activeTab.content}
                  originalValue={activeTab.headContent ?? ""}
                  diffMode={diffMode}
                  wordWrap={wordWrap}
                  minimap={minimap}
                  onChange={(val) => {
                    const p = activeTab.path;
                    setTabs((prev) =>
                      prev.map((t) => (t.path === p ? { ...t, content: val } : t)),
                    );
                  }}
                  onSave={() => void handleSave(activeTab.path)}
                  onCursorChange={setCursor}
                />
              )}
            </div>

            <div className="ideStatusBar">
              <span>
                行 {cursor.line}，列 {cursor.column}
              </span>
              <span>{activeLang.toUpperCase()}</span>
              <span>UTF-8</span>
              <span>{dirty ? "未保存 (⌘S 保存)" : "已保存"}</span>
            </div>
          </>
        ) : (
          <div className="ideEmpty">
            <Code2 size={36} className="ideEmptyIcon" />
            <h4>IDE 代码编辑模式</h4>
            <p>从左侧资源管理器点击文件即可编辑，支持语法高亮、多标签页、对比 HEAD 差异及 ⌘S 快速保存。</p>
            <button onClick={() => void openExternal()}>
              <ExternalLink size={14} /> 在外部编辑器中打开项目
            </button>
          </div>
        )}
      </div>

      {menu && <ContextMenu menu={menu} close={() => setMenu(null)} />}
    </article>
  );
}
