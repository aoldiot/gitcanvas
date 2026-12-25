import { draft, listenDraft, publish, saveDraft } from "./drafts";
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
  History,
  Columns2,
  Rows2,
  Check,
} from "lucide-react";
import { invoke } from "../../lib/gitInvoke";
import { workFiles } from "../../lib/workModel";
import type { WorkSnapshot } from "../work/WorkView";
import { ContextMenu, type ContextMenuState } from "../common/ContextMenu";
import { CustomSelect } from "../common/CustomSelect";
import {
  MonacoEditor,
  type BlameLine,
  type CursorPos,
} from "./MonacoEditor";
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

type ExternalEditor = {
  id: string;
  name: string;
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
  branch: string;
  request?: { file: string };
  workSnap?: WorkSnapshot;
  onSaved: () => void;
  notify: (msg: string) => void;
};

const STORAGE_TREE_W = "gitcanvas.ide.treeW";
const STORAGE_EDITOR_ID = "gitcanvas.ide.externalEditor";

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

export function IdeView({ repo, branch, request, workSnap, onSaved, notify }: Props) {
  const [treeW, setTreeW] = useState<number>(() => {
    const raw = Number(localStorage.getItem(STORAGE_TREE_W));
    return Number.isFinite(raw) && raw >= 180 ? clamp(raw, 180, 480) : 250;
  });

  const [dirMap, setDirMap] = useState<Record<string, DirEntryItem[]>>({});
  const [expanded, setExpanded] = useState<Record<string, boolean>>({
    "": true,
  });
  const [loadingDir, setLoadingDir] = useState<Record<string, boolean>>({});
  const [selectedPath, setSelectedPath] = useState<string>("");

  const [search, setSearch] = useState("");
  const [searchResults, setSearchResults] = useState<string[]>([]);
  const [searching, setSearching] = useState(false);

  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activePath, setActivePath] = useState<string>("");
  const [diffMode, setDiffMode] = useState(false);
  const [diffSideBySide, setDiffSideBySide] = useState(true);
  const [compareFilePath, setCompareFilePath] = useState<string | null>(null);

  const [splitOpen, setSplitOpen] = useState(false);
  const [splitPath, setSplitPath] = useState<string>("");
  const [splitRatio, setSplitRatio] = useState(0.5);
  const splitContainerRef = useRef<HTMLDivElement>(null);

  const [wordWrap, setWordWrap] = useState(false);
  const [minimap, setMinimap] = useState(true);
  const [showBlame, setShowBlame] = useState(false);
  const [blameCache, setBlameCache] = useState<Record<string, BlameLine[]>>({});
  const [blameLoading, setBlameLoading] = useState<Record<string, boolean>>({});

  const [cursor, setCursor] = useState<CursorPos>({ line: 1, column: 1 });
  const [saving, setSaving] = useState(false);

  const [extEditors, setExtEditors] = useState<ExternalEditor[] | null>(null);
  const [extScanning, setExtScanning] = useState(false);
  const [extMenuOpen, setExtMenuOpen] = useState(false);
  const [preferredEditor, setPreferredEditor] = useState<string>(
    () => localStorage.getItem(STORAGE_EDITOR_ID) || "",
  );
  const extPickerRef = useRef<HTMLDivElement>(null);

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

  const scanExternalEditors = useCallback(async () => {
    setExtScanning(true);
    try {
      const list = await invoke<ExternalEditor[]>("detect_external_editors");
      setExtEditors(list);
    } catch {
      setExtEditors([]);
    } finally {
      setExtScanning(false);
    }
  }, []);

  useEffect(() => {
    void scanExternalEditors();
  }, [scanExternalEditors]);

  useEffect(() => {
    if (!extMenuOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!extPickerRef.current?.contains(e.target as Node)) {
        setExtMenuOpen(false);
      }
    };
    window.addEventListener("pointerdown", onDown);
    return () => window.removeEventListener("pointerdown", onDown);
  }, [extMenuOpen]);

  // Reset state when switching repository
  useEffect(() => {
    setDirMap({});
    setExpanded({ "": true });
    setSelectedPath("");
    setTabs([]);
    setActivePath("");
    setDiffMode(false);
    setCompareFilePath(null);
    setSplitOpen(false);
    setSplitPath("");
    setBlameCache({});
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
    async (relPath: string, inSplit = false) => {
      setSelectedPath(relPath);
      const existing = tabs.find((t) => t.path === relPath);
      if (existing) {
        if (inSplit) {
          setSplitOpen(true);
          setSplitPath(relPath);
        } else {
          setActivePath(relPath);
          setCompareFilePath(null);
        }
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
      if (inSplit) {
        setSplitOpen(true);
        setSplitPath(relPath);
      } else {
        setActivePath(relPath);
        setCompareFilePath(null);
      }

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
                  ...draft(repo,branch,relPath),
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
    [repo, tabs, branch],
  );
  const opened = useRef<typeof request>(undefined);
  useEffect(() => {
    if (request && request !== opened.current) {
      opened.current = request;
      void openFile(request.file);
    }
  }, [request, openFile]);
  useEffect(
    () =>
      listenDraft((root, b, file, d) => {
        if (repo === root && branch === b)
          setTabs((prev) =>
            prev.map((t) => (t.path === file ? { ...t, ...d } : t)),
          );
      }),
    [repo, branch],
  );

  const activeTab = useMemo(
    () => tabs.find((t) => t.path === activePath),
    [tabs, activePath],
  );
  const splitTab = useMemo(
    () => tabs.find((t) => t.path === splitPath),
    [tabs, splitPath],
  );
  const compareTab = useMemo(
    () => (compareFilePath ? tabs.find((t) => t.path === compareFilePath) : undefined),
    [tabs, compareFilePath],
  );

  const loadBlame = useCallback(
    async (relPath: string, force = false) => {
      if (!relPath) return;
      if (!force && blameCache[relPath]) return;
      setBlameLoading((prev) => ({ ...prev, [relPath]: true }));
      try {
        const rows = await invoke<BlameLine[]>("git_blame_file", {
          path: repo,
          relPath,
        });
        setBlameCache((prev) => ({ ...prev, [relPath]: rows }));
      } catch {
        setBlameCache((prev) => ({ ...prev, [relPath]: [] }));
      } finally {
        setBlameLoading((prev) => ({ ...prev, [relPath]: false }));
      }
    },
    [repo, blameCache],
  );

  // Auto-load blame for active & split files when showBlame is on
  useEffect(() => {
    if (!showBlame) return;
    if (activeTab && !activeTab.binary && !activeTab.tooLarge && !activeTab.loading) {
      void loadBlame(activeTab.path);
    }
    if (
      splitOpen &&
      splitTab &&
      !splitTab.binary &&
      !splitTab.tooLarge &&
      !splitTab.loading
    ) {
      void loadBlame(splitTab.path);
    }
  }, [showBlame, activeTab, splitOpen, splitTab, loadBlame]);

  // Load HEAD version when diffMode is turned on (and not comparing two files)
  useEffect(() => {
    if (
      !diffMode ||
      compareFilePath ||
      !activeTab ||
      activeTab.binary ||
      activeTab.tooLarge
    )
      return;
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
  }, [diffMode, compareFilePath, activeTab, repo]);

  const handleSave = useCallback(
    async (targetPath?: string) => {
      const p = targetPath ?? activePathRef.current;
      const tab = tabs.find((t) => t.path === p);
      if (!tab || tab.binary || tab.tooLarge || tab.loading) return;
      if (tab.content === tab.savedContent) return;
      setSaving(true);
      try {
        await saveDraft(repo, branch, tab.path, tab);
        notify(`已保存 ${tab.path}`);
        onSaved();
        if (showBlame) {
          void loadBlame(tab.path, true);
        }
      } catch (e) {
        notify(`保存失败：${String(e)}`);
      } finally {
        setSaving(false);
      }
    },
    [tabs, repo, branch, notify, onSaved, showBlame, loadBlame],
  );

  const closeTabsByFilter = useCallback(
    (predicate: (tab: OpenTab, idx: number) => boolean) => {
      const toClose = tabs.filter(predicate);
      if (!toClose.length) return;
      const dirtyList = toClose.filter((t) => t.content !== t.savedContent);
      if (dirtyList.length > 0) {
        const names = dirtyList.map((t) => t.name).join("、");
        const ok = window.confirm(
          `以下文件尚未保存：${names}\n确定放弃修改并关闭标签页吗？`,
        );
        if (!ok) return;
      }
      for (const t of dirtyList)
        publish(repo, branch, t.path, {
          content: t.savedContent,
          savedContent: t.savedContent,
        });
      const closeSet = new Set(toClose.map((t) => t.path));
      setTabs((prev) => {
        const next = prev.filter((t) => !closeSet.has(t.path));
        if (closeSet.has(activePathRef.current)) {
          setActivePath(next[0]?.path ?? "");
        }
        if (closeSet.has(splitPath)) {
          const nextSplit = next.find((t) => t.path !== activePathRef.current);
          if (nextSplit) setSplitPath(nextSplit.path);
          else {
            setSplitOpen(false);
            setSplitPath("");
          }
        }
        if (compareFilePath && closeSet.has(compareFilePath)) {
          setCompareFilePath(null);
          setDiffMode(false);
        }
        return next;
      });
    },
    [tabs, splitPath, compareFilePath, repo, branch],
  );

  const closeTab = useCallback(
    (relPath: string) => {
      closeTabsByFilter((t) => t.path === relPath);
    },
    [closeTabsByFilter],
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

  const openExternalWith = useCallback(
    async (editorId: string | undefined, relPath?: string, line?: number) => {
      setExtMenuOpen(false);
      if (editorId) {
        setPreferredEditor(editorId);
        localStorage.setItem(STORAGE_EDITOR_ID, editorId);
      }
      try {
        const editorName = await invoke<string>("open_in_external_editor", {
          path: repo,
          relPath: relPath || null,
          line: line || null,
          editorId: editorId || preferredEditor || null,
        });
        notify(`已在 ${editorName} 中打开`);
      } catch (e) {
        notify(String(e));
      }
    },
    [repo, preferredEditor, notify],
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
          if (splitPath === promptBox.oldPath) setSplitPath(newPath);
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
        if (
          splitPath === item.path ||
          splitPath.startsWith(`${item.path}/`)
        ) {
          setSplitPath("");
          setSplitOpen(false);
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

  const startResizeSplit = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const box = splitContainerRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    const onMove = (ev: PointerEvent) => {
      const ratio = (ev.clientX - rect.left) / Math.max(1, rect.width);
      setSplitRatio(clamp(ratio, 0.25, 0.75));
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  };

  const openTabMenu = (e: React.MouseEvent, tab: OpenTab, idx: number) => {
    e.preventDefault();
    const hasOthers = tabs.length > 1;
    const hasRight = idx < tabs.length - 1;
    const hasSaved = tabs.some((t) => t.content === t.savedContent);
    const canCompareWithActive =
      !!activeTab &&
      activeTab.path !== tab.path &&
      !activeTab.binary &&
      !tab.binary;

    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: "关闭",
          icon: <X size={14} />,
          onClick: () => closeTab(tab.path),
        },
        {
          label: "关闭其他标签页",
          disabled: !hasOthers,
          onClick: () => closeTabsByFilter((t) => t.path !== tab.path),
        },
        {
          label: "关闭右侧标签页",
          disabled: !hasRight,
          onClick: () => closeTabsByFilter((_t, i) => i > idx),
        },
        {
          label: "关闭已保存的标签页",
          disabled: !hasSaved,
          onClick: () =>
            closeTabsByFilter((t) => t.content === t.savedContent),
        },
        {
          label: "关闭全部标签页",
          danger: true,
          onClick: () => closeTabsByFilter(() => true),
        },
        { divider: true },
        {
          label: "在右侧分屏打开",
          icon: <Columns2 size={14} />,
          onClick: () => {
            setSplitOpen(true);
            setSplitPath(tab.path);
          },
        },
        {
          label: canCompareWithActive
            ? `与当前文件 (${activeTab?.name}) 对比`
            : "与 HEAD 对比",
          icon: <GitCompareArrows size={14} />,
          onClick: () => {
            if (canCompareWithActive) {
              setCompareFilePath(tab.path);
              setDiffMode(true);
            } else {
              setActivePath(tab.path);
              setCompareFilePath(null);
              setDiffMode(true);
            }
          },
        },
        { divider: true },
        {
          label: "复制相对路径",
          icon: <Copy size={14} />,
          onClick: () => {
            void navigator.clipboard.writeText(tab.path);
            notify(`已复制路径：${tab.path}`);
          },
        },
        {
          label: "在外部编辑器中打开",
          icon: <ExternalLink size={14} />,
          onClick: () => void openExternalWith(undefined, tab.path),
        },
      ],
    });
  };

  const openTreeMenu = (e: React.MouseEvent, item: DirEntryItem) => {
    e.preventDefault();
    const targetDir = item.isDir ? item.path : parentDir(item.path);
    setMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        ...(!item.isDir
          ? [
              {
                label: "在右侧分屏打开",
                icon: <Columns2 size={14} />,
                onClick: () => void openFile(item.path, true),
              },
              { divider: true as const },
            ]
          : []),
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
          onClick: () =>
            void openExternalWith(undefined, item.isDir ? undefined : item.path),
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
      const isActive = item.path === activePath || item.path === selectedPath;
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
                {isOpen ? (
                  <ChevronDown size={13} />
                ) : (
                  <ChevronRight size={13} />
                )}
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
              {loadingDir[item.path] && !dirMap[item.path]?.length ? (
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

  const toggleSplit = () => {
    if (splitOpen) {
      setSplitOpen(false);
    } else {
      const other = tabs.find((t) => t.path !== activePath);
      setSplitPath(other?.path ?? activePath);
      setSplitOpen(true);
    }
  };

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
            <button title="折叠全部" onClick={() => setExpanded({ "": true })}>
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
          ) : loadingDir[""] && !dirMap[""]?.length ? (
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
            {tabs.map((tab, idx) => {
              const isDirty = tab.content !== tab.savedContent;
              const isActive = tab.path === activePath;
              return (
                <div
                  key={tab.path}
                  className={"ideTab " + (isActive ? "active" : "")}
                  title={`${tab.path}（右键查看更多操作）`}
                  onClick={() => {
                    setActivePath(tab.path);
                    setCompareFilePath(null);
                  }}
                  onContextMenu={(e) => openTabMenu(e, tab, idx)}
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
          <div className="ideTopActions" ref={extPickerRef}>
            <button
              className={extMenuOpen ? "open" : ""}
              title="选择本机已安装的代码编辑器打开"
              onClick={() => {
                if (!extMenuOpen) void scanExternalEditors();
                setExtMenuOpen((v) => !v);
              }}
            >
              <ExternalLink size={14} />
              外部打开
              <ChevronDown size={12} />
            </button>
            {extMenuOpen && (
              <div className="ideExtDropdown">
                <div className="ideExtHead">
                  <span>选择本机代码编辑器</span>
                  <button
                    title="重新扫描本机编辑器"
                    onClick={() => void scanExternalEditors()}
                  >
                    <RefreshCw size={12} />
                  </button>
                </div>
                {extScanning && !extEditors?.length ? (
                  <div className="ideExtEmpty">正在扫描本机编辑器…</div>
                ) : !extEditors || extEditors.length === 0 ? (
                  <div className="ideExtEmpty">
                    未扫描到常见代码编辑器（Cursor / VS Code / IDEA / Zed 等）
                  </div>
                ) : (
                  extEditors.map((ed) => (
                    <button
                      key={ed.id}
                      className={
                        "ideExtItem " +
                        (preferredEditor === ed.id ? "preferred" : "")
                      }
                      onClick={() =>
                        void openExternalWith(
                          ed.id,
                          activeTab?.path,
                          activeTab ? cursor.line : undefined,
                        )
                      }
                    >
                      <span>{ed.name}</span>
                      {preferredEditor === ed.id && <Check size={13} />}
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {activeTab ? (
          <>
            <div className="ideActionBar">
              <span className="ideBreadcrumb" title={activeTab.path}>
                {compareTab && diffMode
                  ? `对比：${compareTab.path}  ↔  ${activeTab.path}`
                  : activeTab.path}
              </span>
              <div className="ideEditorTools">
                <button
                  className={dirty ? "primary" : ""}
                  disabled={
                    !dirty || saving || activeTab.binary || activeTab.tooLarge
                  }
                  title="保存文件 (⌘S / Ctrl+S)"
                  onClick={() => void handleSave(activeTab.path)}
                >
                  <Save size={13} />
                  {saving ? "保存中…" : "保存"}
                </button>
                <button
                  className={showBlame ? "active" : ""}
                  disabled={activeTab.binary || activeTab.tooLarge || diffMode}
                  title="开启/关闭 Git 追溯（在左侧显示每行作者与提交时间）"
                  onClick={() => setShowBlame((v) => !v)}
                >
                  <History size={13} />
                  Git 追溯
                </button>
                <button
                  className={diffMode ? "active" : ""}
                  disabled={activeTab.binary || activeTab.tooLarge}
                  title="与 HEAD 版本进行代码对比"
                  onClick={() => {
                    if (diffMode) {
                      setDiffMode(false);
                      setCompareFilePath(null);
                    } else {
                      setCompareFilePath(null);
                      setDiffMode(true);
                    }
                  }}
                >
                  <GitCompareArrows size={13} />
                  {compareTab && diffMode ? "退出文件对比" : "对比 HEAD"}
                </button>
                {diffMode && (
                  <button
                    className={diffSideBySide ? "active" : ""}
                    title={
                      diffSideBySide
                        ? "当前为双栏对比，点击切换单栏行内对比"
                        : "当前为单栏对比，点击切换双栏对比"
                    }
                    onClick={() => setDiffSideBySide((v) => !v)}
                  >
                    {diffSideBySide ? (
                      <Columns2 size={13} />
                    ) : (
                      <Rows2 size={13} />
                    )}
                    {diffSideBySide ? "双栏" : "单栏"}
                  </button>
                )}
                <button
                  className={splitOpen ? "active" : ""}
                  title="开启/关闭左右分屏编辑"
                  onClick={toggleSplit}
                >
                  <Columns2 size={13} />
                  分屏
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
                  title="显示/隐藏右侧代码缩略图"
                  onClick={() => setMinimap((v) => !v)}
                >
                  <MapIcon size={13} />
                </button>
              </div>
            </div>

            <div className="ideSplitBody" ref={splitContainerRef}>
              <div
                className="ideEditorBody"
                style={
                  splitOpen
                    ? { flex: `0 0 ${Math.round(splitRatio * 1000) / 10}%` }
                    : undefined
                }
              >
                {activeTab.loading ? (
                  <div className="ideEmpty">正在读取文件…</div>
                ) : activeTab.error ? (
                  <div className="ideEmpty">读取失败：{activeTab.error}</div>
                ) : activeTab.binary ? (
                  <div className="ideEmpty">
                    <p>
                      该文件为二进制文件（{formatBytes(activeTab.size)}
                      ），无法在文本编辑器中显示。
                    </p>
                    <button
                      onClick={() =>
                        void openExternalWith(undefined, activeTab.path)
                      }
                    >
                      <ExternalLink size={14} /> 在外部应用中打开
                    </button>
                  </div>
                ) : activeTab.tooLarge ? (
                  <div className="ideEmpty">
                    <p>
                      文件体积超过 2 MB（{formatBytes(activeTab.size)}
                      ），为避免卡顿已跳过内置编辑。
                    </p>
                    <button
                      onClick={() =>
                        void openExternalWith(undefined, activeTab.path)
                      }
                    >
                      <ExternalLink size={14} /> 在外部编辑器中打开
                    </button>
                  </div>
                ) : (
                  <MonacoEditor
                    path={activeTab.path}
                    value={activeTab.content}
                    originalValue={
                      compareTab && diffMode
                        ? compareTab.content
                        : (activeTab.headContent ?? "")
                    }
                    diffMode={diffMode}
                    diffSideBySide={diffSideBySide}
                    wordWrap={wordWrap}
                    minimap={minimap}
                    showBlame={showBlame}
                    blameLines={blameCache[activeTab.path] ?? []}
                    blameLoading={!!blameLoading[activeTab.path]}
                    onChange={(val) => {
                      publish(repo, branch, activeTab.path, {
                        content: val,
                        savedContent: activeTab.savedContent,
                      });
                    }}
                    onSave={() => void handleSave(activeTab.path)}
                    onCursorChange={setCursor}
                  />
                )}
              </div>

              {splitOpen && (
                <>
                  <div
                    className="resizer"
                    title="拖动调整分屏比例"
                    onPointerDown={startResizeSplit}
                  />
                  <div className="ideSplitPane">
                    <div className="ideSplitHeader">
                      <div className="ideSplitPicker">
                        <CustomSelect
                          icon={<FileCode2 size={13} />}
                          value={splitTab?.path ?? ""}
                          options={tabs.map((t) => ({
                            value: t.path,
                            label: t.path,
                          }))}
                          onChange={(val) => setSplitPath(val)}
                          title="切换右侧分屏文件"
                        />
                      </div>
                      {splitTab &&
                        splitTab.content !== splitTab.savedContent && (
                          <button
                            className="ideSplitSaveBtn"
                            title="保存右侧分屏文件"
                            onClick={() => void handleSave(splitTab.path)}
                          >
                            <Save size={12} /> 保存
                          </button>
                        )}
                      <button
                        className="ideSplitCloseBtn"
                        title="关闭分屏"
                        onClick={() => setSplitOpen(false)}
                      >
                        <X size={13} />
                      </button>
                    </div>
                    <div className="ideEditorBody">
                      {splitTab && !splitTab.binary && !splitTab.tooLarge ? (
                        <MonacoEditor
                          path={splitTab.path}
                          value={splitTab.content}
                          wordWrap={wordWrap}
                          minimap={false}
                          showBlame={showBlame}
                          blameLines={blameCache[splitTab.path] ?? []}
                          blameLoading={!!blameLoading[splitTab.path]}
                          onChange={(val) => {
                            publish(repo, branch, splitTab.path, {
                              content: val,
                              savedContent: splitTab.savedContent,
                            });
                          }}
                          onSave={() => void handleSave(splitTab.path)}
                        />
                      ) : (
                        <div className="ideEmpty">请选择可编辑的文本文件</div>
                      )}
                    </div>
                  </div>
                </>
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
            <h4>代码编辑</h4>
            <p>
              从左侧资源管理器点击文件即可编辑，支持多标签页、Git
              追溯、分屏编辑、HEAD 差异对比及 ⌘S 快速保存。
            </p>
          </div>
        )}
      </div>

      {menu && <ContextMenu menu={menu} close={() => setMenu(null)} />}
    </article>
  );
}
