import { createRoot } from "react-dom/client";
import { useState, useEffect, useRef } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  GitBranch,
  FolderOpen,
  PanelRight,
  Search,
  RefreshCw,
  Workflow,
  History,
  Copy,
  Check,
  GitCommitHorizontal,
  PanelLeft,
  Plus,
  Ellipsis,
  Box,
  Cherry,
  Undo2,
  Redo2,
  X,
  Flag,
  GitMerge,
  GitCompareArrows,
  Cloud,
  ArrowDownToLine,
  ArrowUpFromLine,
  FileDiff,
  Pencil,
  Trash2,
  GitBranchPlus,
  Download,
  Loader2,
} from "lucide-react";
import { Merge, type Pair } from "./Merge";
import {
  Modal,
  BranchDialog,
  ChangeDialog,
  Projects,
  type Change,
  type Edit,
} from "./Actions";
import {
  PushDialog,
  RemoteDialog,
  type RemoteBranch,
  type RemoteInfo,
} from "./Remote";
import { WorkView, type WorkSnapshot } from "./WorkView";
import { ConflictMerge, type ConflictRequest } from "./ConflictMerge";
import { ContextMenu, type ContextMenuState } from "./ContextMenu";
import Board from "./Board";
import {
  parse,
  colors,
  ago,
  defaultBase,
  type Branch,
  type BranchDiff,
  type BranchStatus,
  type Commit,
} from "./data";
import "./style.css";

function restore(repo: string, rows: Branch[]) {
  const names: string[] = JSON.parse(
    localStorage.getItem("tree:" + repo) ?? "[]",
  );
  const keep = names
    .map((name) => rows.findIndex((b) => b.name === name))
    .filter((i) => i >= 0);
  return keep.length ? keep : rows.slice(0, 5).map((_, i) => i);
}
function restoreBase(repo: string, rows: Branch[]) {
  const saved = localStorage.getItem("base:" + repo);
  if (saved && rows.some((r) => r.name === saved)) return saved;
  return defaultBase(rows);
}
type PushTarget = {endpoint:string; remote:string; branch:string; destination:string; head:string; track:boolean};
function App() {
  const [pushChoices, setPushChoices] = useState<PushTarget[]>([]);
  const generation = useRef(0);
  const workRequest = useRef(0);
  const remoteRequest = useRef(0);
  const activeRepo = useRef("");
  const [recent, remember] = useState<string[]>(() =>
    JSON.parse(localStorage.getItem("recent") ?? "[]"),
  );
  useEffect(
    () => localStorage.setItem("recent", JSON.stringify(recent)),
    [recent],
  );
  const [edit, manage] = useState<Edit | null>(null),
    [change, request] = useState<Change | null>(null),
    [remoteEdit, setRemoteEdit] = useState<{
      branch: RemoteBranch;
      op: "checkout" | "delete";
    } | null>(null),
    [pushOpen, setPushOpen] = useState(false),
    [conflictReq, setConflictReq] = useState<ConflictRequest | null>(null),
    [ctxMenu, setCtxMenu] = useState<ContextMenuState | null>(null);
  const [pair, merging] = useState<Pair | null>(null);
  const [leftW, setLeftW] = useState(() =>
    Number(localStorage.getItem("w:left") || 236),
  );
  const [rightW, setRightW] = useState(() =>
    Number(localStorage.getItem("w:right") || 324),
  );
  useEffect(() => localStorage.setItem("w:left", String(leftW)), [leftW]);
  useEffect(() => localStorage.setItem("w:right", String(rightW)), [rightW]);
  const [repo, path] = useState(""),
    [rows, list] = useState<Branch[]>([]),
    [selected, select] = useState(0),
    [focus, locate] = useState(0);
  const [base, setBase] = useState("");
  const [compare, setCompare] = useState<Record<string, BranchStatus>>({});
  const [diff, setDiff] = useState<BranchDiff | null>(null);
  const [remoteInfo, setRemoteInfo] = useState<RemoteInfo | null>(null);
  const [undoInfo, setUndoInfo] = useState<{
    branch: string;
    can_undo: boolean;
    undo_title: string;
    undo_count: number;
    can_redo: boolean;
    redo_title: string;
    redo_count: number;
  } | null>(null);
  const [workSnap, setWorkSnap] = useState<WorkSnapshot>();
  const [rightTab, setRightTab] = useState<"compare" | "commit">("compare");
  const [left, L] = useState(true),
    [right, R] = useState(true),
    [mode, M] = useState<"canvas" | "history" | "work">("canvas"),
    [query, Q] = useState("");
  const [order, setOrder] = useState<number[]>([]);
  useEffect(() => {
    if (base && repo) localStorage.setItem("base:" + repo, base);
  }, [repo, base]);
  useEffect(() => {
    if (repo && rows.length) {
      localStorage.setItem(
        "tree:" + repo,
        JSON.stringify(order.map((i) => rows[i]?.name).filter(Boolean)),
      );
    }
  }, [repo, rows, order]);
  useEffect(() => {
    if (recent[0] && isTauri()) void load(recent[0]);
  }, []);
  const [logs, setLogs] = useState<Record<number, Commit[]>>({});
  const log = logs[selected] ?? [];
  const [idx, I] = useState(0),
    [notice, say] = useState(""),
    [busy, B] = useState(false),
    [busyText, setBusyText] = useState("");
  const b = rows[selected],
    c = log[idx];
  async function load(
    p: string,
    target?: string,
    success = false,
    message?: string,
  ) {
    // Ignore a late refresh callback from an operation on a previous repository.
    if (repo && p === repo && activeRepo.current !== repo) return;
    const ticket = ++generation.current;
    if (!p) {
      activeRepo.current = "";
      path("");
      list([]);
      setLogs({});
      setOrder([]);
      setBase("");
      setCompare({});
      setDiff(null);
      return;
    }
    const sameRepo = p === repo;
    B(true);
    setBusyText(sameRepo ? "正在同步分支与画布…" : "正在加载仓库…");
    try {
      const data = await invoke<string>("branches", { path: p });
      if (ticket !== generation.current) return;
      if (!data) throw Error("此仓库暂无本地分支，请选择已有提交的仓库。");
      const result = data
        .trimEnd()
        .split("\n")
        .map((line) => {
          const [name, head, ...rest] = line.split("\0");
          return { name, head: head === "*", ...parse(rest.join("\0")) };
        });

      const visible = restore(p, result);
      const index = result.findIndex((row) => row.name === target);
      if (index >= 0 && !visible.includes(index)) visible.push(index);

      // Pre-fetch visible branch histories in parallel before updating state
      // so the canvas updates smoothly without flickering or resetting scroll.
      const freshLogs: Record<number, Commit[]> = {};
      await Promise.all(
        visible.map(async (i) => {
          const branch = result[i];
          if (!branch) return;
          freshLogs[i] = (
            await invoke<string>("history", { path: p, oid: branch.oid })
          )
            .trimEnd()
            .split("\n")
            .map(parse);
        }),
      );

      if (ticket !== generation.current) return;
      activeRepo.current = p;
      ++workRequest.current;
      ++remoteRequest.current;
      setPushChoices([]);
      setRemoteInfo(null);
      setWorkSnap(undefined);
      setCompare({});
      setDiff(null);
      remember((old) => [p, ...old.filter((v) => v !== p)].slice(0, 12));
      path(p);
      list(result);
      setLogs(freshLogs);
      setBase(restoreBase(p, result));
      setOrder(visible);
      select(visible.find((i) => result[i].name === target) ?? visible[0]);
      I(0);
      if (!sameRepo) {
        locate(0);
        Q("");
        M("canvas");
      }
      say(
        message
          ? message
          : success
            ? "已合并到 " + target + " · 未推送"
            : "已刷新本地分支",
      );
    } catch (e) {
      if (ticket !== generation.current) return;
      say((success || message ? "操作成功，但刷新失败。" : "") + String(e));
    } finally {
      if (ticket === generation.current) {
        B(false);
        setBusyText("");
      }
    }
  }
  async function reloadWork(p = repo) {
    if (activeRepo.current !== p) return;
    const id = ++workRequest.current;
    if (!p) {
      setWorkSnap(undefined);
      return;
    }
    try {
      const data = await invoke<WorkSnapshot>("work_status", { path: p });
      if (id === workRequest.current) setWorkSnap(data);
    } catch {
      if (id !== workRequest.current) return;
      setWorkSnap(undefined);
    }
  }
  async function reloadRemote(p = repo) {
    if (activeRepo.current !== p) return;
    const id = ++remoteRequest.current;
    if (!p) {
      setRemoteInfo(null);
      return;
    }
    try {
      const data = await invoke<RemoteInfo>("remote_info", { path: p });
      if (id === remoteRequest.current) setRemoteInfo(data);
    } catch {
      if (id !== remoteRequest.current) return;
      setRemoteInfo(null);
    }
  }
  async function reloadUndo(p = repo) {
    if (!p) {
      setUndoInfo(null);
      return;
    }
    try {
      setUndoInfo(await invoke("undo_state", { path: p }));
    } catch {
      setUndoInfo(null);
    }
  }
  useEffect(() => {
    void reloadWork(repo);
    void reloadRemote(repo);
    void reloadUndo(repo);
  }, [repo, rows]);
  async function runUndoRedo(kind: "undo" | "redo") {
    if (!repo || busy) return;
    B(true);
    setBusyText(kind === "undo" ? "正在撤销未推送提交…" : "正在恢复已撤销提交…");
    try {
      const msg = await invoke<string>(
        kind === "undo" ? "undo_commit" : "redo_commit",
        { path: repo },
      );
      await load(repo, rows.find((r) => r.head)?.name, false, msg);
    } catch (e) {
      say(String(e));
    } finally {
      B(false);
      setBusyText("");
    }
  }
  useEffect(() => {
    const isTyping = (t: EventTarget | null) =>
      t instanceof HTMLElement &&
      (t.tagName === "INPUT" ||
        t.tagName === "TEXTAREA" ||
        t.tagName === "SELECT" ||
        t.isContentEditable);
    const onKey = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== "z") return;
      if (isTyping(e.target) || !repo || busy) return;
      if (e.shiftKey) {
        if (undoInfo?.can_redo) {
          e.preventDefault();
          void runUndoRedo("redo");
        }
      } else if (undoInfo?.can_undo) {
        e.preventDefault();
        void runUndoRedo("undo");
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [repo, busy, undoInfo, rows]);
  async function quickRemote(op: "fetch" | "pull" | "push", choice?: PushTarget) {
    if (activeRepo.current !== repo) return;
    if (!repo || busy) {
      if (!repo) say("示例仓库不支持远程同步，请先打开本地仓库");
      return;
    }
    B(true);
    setBusyText(
      op === "fetch"
        ? "正在获取远程分支更新…"
        : op === "pull"
          ? "正在拉取远程代码…"
          : "正在推送到远程仓库…",
    );
    try {
      let target = choice;
      if (op === "push" && !target) {
        const options = await invoke<PushTarget[]>("push_targets", {path: repo});
        if (activeRepo.current !== repo) return;
        if (!options.length || options[0].branch !== rows.find(r=>r.head)?.name) {
          throw Error("当前分支已变化，请刷新后重试");
        }
        if (options.length > 1 || options[0].destination !== options[0].branch || options[0].track) {
          setPushChoices(options);
          return;
        }
        target = options[0];
      }
      const msg = target ? await invoke<string>("push_branch", {path:repo,target}) : await invoke<string>("remote_action", {
        path: repo,
        op,
        remote: remoteInfo?.remotes[0]?.name ?? "origin",
        branch: "",
        local: "",
      });
      await load(repo, rows.find((r) => r.head)?.name, false, msg);
    } catch (e) {
      say(String(e));
    } finally {
      B(false);
      setBusyText("");
    }
  }
  function startResize(side: "left" | "right", e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const startX = e.clientX;
    const startW = side === "left" ? leftW : rightW;
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (side === "left") {
        setLeftW(Math.max(180, Math.min(440, startW + dx)));
      } else {
        setRightW(Math.max(250, Math.min(580, startW - dx)));
      }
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
  function openBranchMenu(e: React.MouseEvent, i: number) {
    e.preventDefault();
    const row = rows[i];
    if (!row) return;
    const headBranch = rows.find((r) => r.head);
    const baseBranch = rows.find((r) => r.name === base);
    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: row.head ? "当前已检出此分支" : "签出分支 (Checkout)",
          icon: <Check size={14} />,
          disabled: busy || row.head,
          onClick: () => manage({ branch: row, op: "switch" }),
        },
        {
          label: "基于此分支新建分支",
          icon: <GitBranchPlus size={14} />,
          disabled: busy,
          onClick: () => manage({ branch: row, op: "create" }),
        },
        {
          label: "重命名分支",
          icon: <Pencil size={14} />,
          disabled: busy,
          onClick: () => manage({ branch: row, op: "rename" }),
        },
        { divider: true },
        {
          label: row.name === base ? "已是基准分支" : "设为基准分支",
          icon: <Flag size={14} />,
          disabled: row.name === base,
          onClick: () => {
            setBase(row.name);
            if (!order.includes(i)) setOrder([i, ...order]);
          },
        },
        ...(headBranch && headBranch.name !== row.name
          ? [
              {
                label: `合并到当前分支 (${headBranch.name})`,
                icon: <GitMerge size={14} />,
                disabled: busy,
                onClick: () => merging({ source: row, target: headBranch }),
              },
            ]
          : []),
        ...(baseBranch &&
        baseBranch.name !== row.name &&
        baseBranch.name !== headBranch?.name
          ? [
              {
                label: `合并到基准分支 (${baseBranch.name})`,
                icon: <GitMerge size={14} />,
                disabled: busy,
                onClick: () => merging({ source: row, target: baseBranch }),
              },
            ]
          : []),
        { divider: true },
        {
          label: "删除分支",
          icon: <Trash2 size={14} />,
          danger: true,
          disabled: busy || row.head,
          onClick: () => manage({ branch: row, op: "delete" }),
        },
      ],
    });
  }
  function openRemoteMenu(e: React.MouseEvent, rb: RemoteBranch) {
    e.preventDefault();
    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: "检出为本地分支",
          icon: <GitBranchPlus size={14} />,
          disabled: busy,
          onClick: () => setRemoteEdit({ branch: rb, op: "checkout" }),
        },
        {
          label: "获取远程更新 (Fetch)",
          icon: <Download size={14} />,
          disabled: busy,
          onClick: () => quickRemote("fetch"),
        },
        { divider: true },
        {
          label: "删除远程分支…",
          icon: <Trash2 size={14} />,
          danger: true,
          disabled: busy,
          onClick: () => setRemoteEdit({ branch: rb, op: "delete" }),
        },
      ],
    });
  }
  function openCommitMenu(e: React.MouseEvent, lane: number, commit: Commit) {
    e.preventDefault();
    const src = rows[lane];
    if (!src) return;
    const target =
      rows.find((r) => r.name === base && r !== src) ??
      rows.find((r) => r.head && r !== src) ??
      rows.find((r) => r !== src) ??
      src;
    setCtxMenu({
      x: e.clientX,
      y: e.clientY,
      items: [
        {
          label: `挑选到 ${target.name} (Cherry-pick)`,
          icon: <Cherry size={14} />,
          disabled: busy,
          onClick: () =>
            request({ source: src, commit, target, action: "pick" }),
        },
        {
          label: "撤销这次提交 (Revert)",
          icon: <Undo2 size={14} />,
          disabled: busy,
          onClick: () =>
            request({ source: src, commit, target: src, action: "revert" }),
        },
        {
          label: "恢复分支到此版本",
          icon: <History size={14} />,
          disabled: busy,
          onClick: () =>
            request({ source: src, commit, target: src, action: "restore" }),
        },
        { divider: true },
        {
          label: "从此提交新建分支",
          icon: <GitBranchPlus size={14} />,
          disabled: busy,
          onClick: () => manage({ branch: src, base: commit, op: "create" }),
        },
        {
          label: "复制提交 ID",
          icon: <Copy size={14} />,
          onClick: () =>
            navigator.clipboard
              .writeText(commit.oid)
              .then(() => say("已复制提交 ID"))
              .catch(() => say("无法访问剪贴板")),
        },
      ],
    });
  }
  async function runBatchPick(fromIdx: number, commits: Commit[], toIdx: number) {
    if (!repo || busy || !commits.length) {
      if (!repo) say("示例仓库只读，请先打开本地仓库");
      return;
    }
    const source = rows[fromIdx];
    const target = rows[toIdx];
    if (!source || !target || source.name === target.name) return;
    B(true);
    setBusyText(`正在批量合并 ${commits.length} 个提交到 ${target.name}…`);
    try {
      const count = await invoke<number>("apply_batch_pick", {
        request: {
          path: repo,
          source: source.name,
          target: target.name,
          from: source.oid,
          to: target.oid,
        },
        ids: commits.map((c) => c.oid),
      });
      await load(
        repo,
        target.name,
        false,
        `已批量挑选 ${count} 个提交到 ${target.name} · 未推送`,
      );
    } catch (e) {
      say(String(e));
    } finally {
      B(false);
      setBusyText("");
    }
  }
  const workCount = (workSnap?.files || "").split("\0").filter(Boolean).length;
  useEffect(() => {
    let live = true;
    if (!repo || !base || !rows.some((r) => r.name === base)) {
      setCompare({});
      return;
    }
    invoke<BranchStatus[]>("compare_branches", { path: repo, base })
      .then((items) => {
        if (!live) return;
        const map: Record<string, BranchStatus> = {};
        for (const it of items) map[it.name] = it;
        setCompare(map);
      })
      .catch((e) => {
        if (live) say(String(e));
      });
    return () => {
      live = false;
    };
  }, [repo, rows, base]);
  useEffect(() => {
    let live = true;
    const current = rows[selected];
    if (!repo || !base || !current || !rows.some((r) => r.name === base)) {
      setDiff(null);
      return;
    }
    if (current.name === base) {
      setDiff({
        base,
        target: current.name,
        ahead: 0,
        behind: 0,
        extra: [],
        missing: [],
      });
      return;
    }
    invoke<{
      base: string;
      target: string;
      ahead: number;
      behind: number;
      extra: string;
      missing: string;
    }>("branch_diff", { path: repo, base, target: current.name })
      .then((res) => {
        if (!live) return;
        setDiff({
          base: res.base,
          target: res.target,
          ahead: res.ahead,
          behind: res.behind,
          extra: res.extra ? res.extra.trimEnd().split("\n").map(parse) : [],
          missing: res.missing
            ? res.missing.trimEnd().split("\n").map(parse)
            : [],
        });
      })
      .catch((e) => {
        if (live) say(String(e));
      });
    return () => {
      live = false;
    };
  }, [repo, rows, base, selected]);
  useEffect(() => {
    let live = true;
    if (!repo) return;
    async function read() {
      const missing = order.filter((i) => !logs[i] && rows[i]);
      for (const i of missing) {
        if (!live) return;
        const branch = rows[i];
        try {
          const items = (
            await invoke<string>("history", { path: repo, oid: branch.oid })
          )
            .trimEnd()
            .split("\n")
            .map(parse);
          if (live) setLogs((old) => ({ ...old, [i]: items }));
        } catch (e) {
          if (live) say(String(e));
        }
      }
    }
    read();
    return () => {
      live = false;
    };
  }, [repo, rows, order]);
  function pick(i: number, index = 0) {
    select(i);
    I(index);
    if (!order.includes(i)) setOrder([...order, i]);
  }
  function toggle(i: number) {
    if (!order.includes(i)) {
      setOrder([...order, i]);
      return;
    }
    if (order.length === 1) {
      say("请至少保留一条分支");
      return;
    }
    const remaining = order.filter((j) => j !== i);
    setOrder(remaining);
    if (selected === i) pick(remaining[0]);
  }
  useEffect(() => {
    const t = setTimeout(() => say(""), 4200);
    return () => clearTimeout(t);
  }, [notice]);
  async function choose() {
    if (!isTauri()) {
      say("请在 GitCanvas 桌面窗口中打开本地仓库");
      return;
    }
    const p = await open({ directory: true });
    if (p) load(p);
  }
  function copy() {
    navigator.clipboard
      .writeText(c.oid)
      .then(() => say("已复制提交 ID"))
      .catch(() => say("无法访问剪贴板"));
  }
  const commits = (
    <div className="timeline">
      {log.map((item, i) => (
        <button
          key={item.oid}
          className={idx === i ? "current" : ""}
          onClick={() => {
            I(i);
            R(true);
          }}
        >
          <GitCommitHorizontal />
          <span>
            {item.title}
            <footer>
              <code>{item.oid.slice(0, 7)}</code> · {item.author} ·{" "}
              {ago(item.time)}
            </footer>
          </span>
        </button>
      ))}
    </div>
  );
  return (
    <main style={{ "--c": colors[selected % 5] } as React.CSSProperties}>
      <header
        data-tauri-drag-region
        className={isTauri() && navigator.platform.includes("Mac") ? "mac" : ""}
      >
        <div className="headerLeft" data-tauri-drag-region>
          <button title="分支侧栏" onClick={() => L(!left)}>
            <PanelLeft />
          </button>
          <Projects
            repo={repo}
            recent={recent}
            choose={choose}
            load={(p) => load(p)}
            forget={(p) => remember((old) => old.filter((v) => v !== p))}
            busy={busy}
          />
        </div>
        <nav>
          <button
            className={mode === "canvas" ? "chosen" : ""}
            onClick={() => M("canvas")}
          >
            <Workflow />
            分支画布
          </button>
          <button
            className={mode === "history" ? "chosen" : ""}
            onClick={() => M("history")}
          >
            <History />
            提交历史
          </button>
        </nav>
        <div className="headerRight" data-tauri-drag-region>
          <button
            disabled={busy || !repo || !undoInfo?.can_undo}
            onClick={() => void runUndoRedo("undo")}
            title={
              undoInfo?.can_undo
                ? `撤销未推送提交：${undoInfo.undo_title} (⌘Z)`
                : "没有可撤销的未推送提交（已推送提交不可撤销）"
            }
          >
            <Undo2 size={15} />
            撤销
          </button>
          <button
            disabled={busy || !repo || !undoInfo?.can_redo}
            onClick={() => void runUndoRedo("redo")}
            title={
              undoInfo?.can_redo
                ? `恢复已撤销提交：${undoInfo.redo_title} (⌘⇧Z)`
                : "没有可恢复的提交"
            }
          >
            <Redo2 size={15} />
            恢复
          </button>
          <em />
          <button
            disabled={busy || !repo}
            onClick={() => quickRemote("fetch")}
            title="获取远程分支更新 (git fetch --prune)"
          >
            <Cloud size={15} />
            获取
          </button>
          <button
            disabled={busy || !repo}
            onClick={() => quickRemote("pull")}
            title="拉取远程提交到当前分支 (git pull)"
          >
            <ArrowDownToLine size={15} />
            拉取
            {remoteInfo && remoteInfo.behind > 0 && (
              <small className="badge behind">↓{remoteInfo.behind}</small>
            )}
          </button>
          <button
            disabled={busy || !repo}
            onClick={() => setPushOpen(true)}
            title="预览并推送当前分支到远程 (git push)"
          >
            <ArrowUpFromLine size={15} />
            推送
            {remoteInfo && remoteInfo.ahead > 0 && (
              <small className="badge ahead">↑{remoteInfo.ahead}</small>
            )}
          </button>
          <em />
          <button disabled={busy} title="打开仓库" onClick={choose}>
            <FolderOpen />
          </button>
          <button disabled={busy} title="刷新" onClick={() => load(repo)}>
            <RefreshCw />
          </button>
          <button title="提交详情" onClick={() => R(!right)}>
            <PanelRight />
          </button>
        </div>
      </header>
      <section>
        {left && (
          <>
            <aside className="left" style={{ width: leftW }}>
              <button
                className={
                  "workMenuBtn " + (mode === "work" ? "activeWork" : "")
                }
                onClick={() => {
                  M("work");
                  void reloadWork();
                }}
              >
                <FileDiff size={16} />
                <span>工作区</span>
                <i />
                {workCount > 0 ? (
                  <small className="workCount">{workCount}</small>
                ) : (
                  <small className="badge synced">干净</small>
                )}
              </button>
              <label>
                <Search />
                <input
                  value={query}
                  placeholder="搜索分支"
                  onChange={(e) => Q(e.target.value)}
                />
                {query && (
                  <button onClick={() => Q("")}>
                    <X />
                  </button>
                )}
              </label>
              <h4>
                本地分支 <i />
                {order.length} / {rows.length}
                <button
                  disabled={busy || !b}
                  title="新建分支"
                  onClick={() => b && manage({ branch: b, op: "create" })}
                >
                  <Plus size={15} />
                </button>
              </h4>
              <div className="scroll">
                {rows.map(
                  (row, i) =>
                    row.name.toLowerCase().includes(query.toLowerCase()) && (
                      <div
                        key={row.name}
                        onContextMenu={(e) => openBranchMenu(e, i)}
                        className={
                          "branchRow " +
                          (row.head ? "isHead " : "") +
                          (i === selected && mode !== "work" ? "current" : "")
                        }
                      >
                        <input
                          type="checkbox"
                          style={{ accentColor: colors[i % 5] }}
                          aria-label={"显示 " + row.name}
                          checked={order.includes(i)}
                          onChange={() => toggle(i)}
                        />
                        <button
                          className="branch"
                          onClick={() => {
                            pick(i);
                            setRightTab("compare");
                            R(true);
                            M("canvas");
                            locate((f) => f + 1);
                          }}
                          data-destination={i}
                          title={
                            row.name +
                            (row.head ? "（当前检出分支）" : "") +
                            " · 右键打开分支菜单"
                          }
                        >
                          <GitBranch style={{ color: colors[i % 5] }} />
                          <span>{row.name}</span>
                          {row.head && (
                            <small className="headPill">当前</small>
                          )}
                          {row.name === base ? (
                            <small className="badge base">基准</small>
                          ) : compare[row.name] ? (
                            compare[row.name].ahead === 0 &&
                            compare[row.name].behind === 0 ? (
                              <small className="badge synced">同步</small>
                            ) : (
                              <span className="rowBadges">
                                {compare[row.name].ahead > 0 && (
                                  <small className="badge ahead">
                                    +{compare[row.name].ahead}
                                  </small>
                                )}
                                {compare[row.name].behind > 0 && (
                                  <small className="badge behind">
                                    -{compare[row.name].behind}
                                  </small>
                                )}
                              </span>
                            )
                          ) : null}
                        </button>
                        <button
                          className="more"
                          disabled={busy}
                          title={row.name + " · 分支菜单"}
                          onClick={(e) => openBranchMenu(e, i)}
                        >
                          <Ellipsis size={16} />
                        </button>
                      </div>
                    ),
                )}
                {!rows.some((r) =>
                  r.name.toLowerCase().includes(query.toLowerCase()),
                ) && <p>没有匹配的分支</p>}
                {repo && (
                  <>
                    <h4 className="remoteHead">
                      远程分支 <i />
                      {remoteInfo?.branches.length ?? 0}
                      <button
                        disabled={busy}
                        title="获取远程分支更新"
                        onClick={() => quickRemote("fetch")}
                      >
                        <RefreshCw size={13} />
                      </button>
                    </h4>
                    {(remoteInfo?.branches ?? [])
                      .filter((rb) =>
                        rb.full.toLowerCase().includes(query.toLowerCase()),
                      )
                      .map((rb) => (
                        <div
                          key={rb.full}
                          className="branchRow remoteRow"
                          onContextMenu={(e) => openRemoteMenu(e, rb)}
                        >
                          <button
                            className="branch"
                            title={
                              rb.full +
                              " · " +
                              rb.title +
                              " · 右键管理远程分支"
                            }
                          >
                            <Cloud size={14} />
                            <span>{rb.full}</span>
                          </button>
                          <button
                            className="more"
                            disabled={busy}
                            title={rb.full + " · 远程分支管理"}
                            onClick={(e) => openRemoteMenu(e, rb)}
                          >
                            <Ellipsis size={15} />
                          </button>
                        </div>
                      ))}
                    {remoteInfo && remoteInfo.branches.length === 0 && (
                      <p className="emptyDiff">暂无远程分支</p>
                    )}
                  </>
                )}
              </div>
            </aside>
            <div
              className="resizer"
              title="拖动调整左侧栏宽度"
              onPointerDown={(e) => startResize("left", e)}
            />
          </>
        )}
        <article hidden={mode !== "canvas"}>
          {repo && rows.length > 0 ? (
            <Board
              key={repo}
              transfer={(i, c, j, action) => {
                if (!busy)
                  request({
                    source: rows[i],
                    commit: c,
                    target: rows[j],
                    action,
                  });
              }}
              merge={(i, j) => {
                if (!busy) merging({ source: rows[i], target: rows[j] });
              }}
              batchPick={(from, commits, to) => {
                if (!busy) void runBatchPick(from, commits, to);
              }}
              rows={rows}
              selected={selected}
              select={(i, index, showDiff) => {
                pick(i, index);
                setRightTab(showDiff ? "compare" : "commit");
                R(true);
              }}
              order={order}
              reorder={setOrder}
              logs={logs}
              active={c?.oid}
              focus={focus}
              base={base}
              setBase={(name) => {
                setBase(name);
                const idx = rows.findIndex((r) => r.name === name);
                if (idx >= 0 && !order.includes(idx)) setOrder([idx, ...order]);
              }}
              compare={compare}
              diff={diff}
              onBranchContext={openBranchMenu}
              onCommitContext={openCommitMenu}
            />
          ) : (
            <div className="emptyRepo">
              <Box size={36} />
              <h2>打开本地 Git 仓库</h2>
              <p>选择任意本地仓库文件夹，在画布中直观对比分支、拖拽对齐合并与解决冲突。</p>
              <button className="primary" onClick={choose}>
                <FolderOpen size={15} />
                打开本地仓库
              </button>
              {recent.length > 0 && (
                <div className="emptyRecent">
                  <h4>最近项目</h4>
                  {recent.slice(0, 5).map((p) => (
                    <button key={p} onClick={() => load(p)}>
                      <Box size={14} />
                      <span>{p.split(/[\\/]/).pop()}</span>
                      <small>{p}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </article>
        {mode === "history" && (
          <article className="history">
            <h3>{b ? b.name + " · 最近提交" : "提交历史"}</h3>
            {commits}
          </article>
        )}
        {mode === "work" && (
          <WorkView
            repo={repo}
            snapshot={workSnap}
            reloadStatus={() => reloadWork()}
            refreshRepo={(target, message) => load(repo, target, false, message)}
            pushAfterCommit={async () => setPushOpen(true)}
          />
        )}
        {right && mode !== "work" && (
          <>
            <div
              className="resizer"
              title="拖动调整右侧栏宽度"
              onPointerDown={(e) => startResize("right", e)}
            />
            <aside className="right" style={{ width: rightW }}>
            <h3>
              <div className="panelTabs">
                <button
                  className={rightTab === "compare" ? "chosen" : ""}
                  onClick={() => setRightTab("compare")}
                >
                  <GitCompareArrows size={14} />
                  分支对比
                </button>
                <button
                  className={rightTab === "commit" ? "chosen" : ""}
                  onClick={() => setRightTab("commit")}
                >
                  <GitCommitHorizontal size={14} />
                  提交详情
                </button>
              </div>
              <i />
              <button title="关闭" onClick={() => R(false)}>
                <X />
              </button>
            </h3>
            {rightTab === "compare" && b && (
              <div className="comparePanel">
                <div className="compareHead">
                  <strong>
                    <GitBranch size={15} />
                    <span>{b.name}</span>
                    {b.name === base && <small className="badge base">基准</small>}
                  </strong>
                  {b.name !== base ? (
                    <p className="compareSub">
                      相对基准分支 <code>{base}</code>：
                      {diff ? (
                        diff.ahead === 0 && diff.behind === 0 ? (
                          <span className="badge synced">完全同步</span>
                        ) : (
                          <>
                            {diff.ahead > 0 && (
                              <span className="badge ahead">
                                领先 +{diff.ahead}
                              </span>
                            )}
                            {diff.behind > 0 && (
                              <span className="badge behind">
                                落后 -{diff.behind}
                              </span>
                            )}
                          </>
                        )
                      ) : (
                        "计算中…"
                      )}
                    </p>
                  ) : (
                    <p className="compareSub">
                      当前为基准分支，以下展示其他分支相对 <code>{base}</code> 的版本进度：
                    </p>
                  )}
                  {b.name !== base && (
                    <div className="compareQuick">
                      <button
                        disabled={busy}
                        onClick={() => setBase(b.name)}
                        title={"将 " + b.name + " 设为基准分支"}
                      >
                        <Flag size={13} />
                        设为基准
                      </button>
                      {diff && diff.behind > 0 && (
                        <button
                          disabled={busy}
                          onClick={() => {
                            const baseBranch = rows.find(
                              (r) => r.name === base,
                            );
                            if (baseBranch)
                              merging({ source: baseBranch, target: b });
                          }}
                        >
                          <GitMerge size={13} />
                          合入 {base}
                        </button>
                      )}
                      {diff && diff.ahead > 0 && (
                        <button
                          disabled={busy}
                          onClick={() => {
                            const baseBranch = rows.find(
                              (r) => r.name === base,
                            );
                            if (baseBranch)
                              merging({ source: b, target: baseBranch });
                          }}
                        >
                          <GitMerge size={13} />
                          合并到 {base}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {b.name === base ? (
                  <div className="overviewList">
                    {rows
                      .map((r, i) => ({
                        row: r,
                        index: i,
                        st: compare[r.name] ?? {
                          name: r.name,
                          ahead: 0,
                          behind: 0,
                        },
                      }))
                      .filter((x) => x.row.name !== base)
                      .sort(
                        (a, b2) =>
                          b2.st.ahead - a.st.ahead ||
                          b2.st.behind - a.st.behind,
                      )
                      .map(({ row, index, st }) => (
                        <button
                          key={row.name}
                          className="overviewRow"
                          onClick={() => {
                            pick(index);
                            setRightTab("compare");
                            locate((f) => f + 1);
                          }}
                        >
                          <GitBranch
                            size={14}
                            style={{ color: colors[index % 5] }}
                          />
                          <span>{row.name}</span>
                          {st.ahead === 0 && st.behind === 0 ? (
                            <small className="badge synced">同步</small>
                          ) : (
                            <span className="rowBadges">
                              {st.ahead > 0 && (
                                <small className="badge ahead">
                                  +{st.ahead}
                                </small>
                              )}
                              {st.behind > 0 && (
                                <small className="badge behind">
                                  -{st.behind}
                                </small>
                              )}
                            </span>
                          )}
                        </button>
                      ))}
                  </div>
                ) : (
                  <div className="diffLists">
                    <div className="diffGroup">
                      <h4>
                        <i className="dot ahead" />
                        多了 {diff?.ahead ?? 0} 个提交
                        <span>（{b.name} 独有）</span>
                      </h4>
                      {diff?.extra.length ? (
                        diff.extra.map((item) => {
                          const baseBranch = rows.find((r) => r.name === base);
                          return (
                            <div className="diffItem" key={item.oid}>
                              <button
                                className="diffCommit"
                                onClick={() => {
                                  const pos = log.findIndex(
                                    (x) => x.oid === item.oid,
                                  );
                                  if (pos >= 0) I(pos);
                                  setRightTab("commit");
                                }}
                              >
                                <span>{item.title}</span>
                                <footer>
                                  <code>{item.oid.slice(0, 7)}</code> ·{" "}
                                  {item.author} · {ago(item.time)}
                                </footer>
                              </button>
                              {baseBranch && (
                                <button
                                  className="miniPick"
                                  disabled={busy}
                                  title={"挑选此提交到 " + base}
                                  onClick={() =>
                                    request({
                                      source: b,
                                      commit: item,
                                      target: baseBranch,
                                      action: "pick",
                                    })
                                  }
                                >
                                  <Cherry size={13} />
                                </button>
                              )}
                            </div>
                          );
                        })
                      ) : (
                        <p className="emptyDiff">没有多出的提交</p>
                      )}
                    </div>
                    <div className="diffGroup">
                      <h4>
                        <i className="dot behind" />
                        缺少 {diff?.behind ?? 0} 个提交
                        <span>（来自 {base}）</span>
                      </h4>
                      {diff?.missing.length ? (
                        diff.missing.map((item) => {
                          const baseBranch = rows.find((r) => r.name === base);
                          return (
                            <div className="diffItem" key={item.oid}>
                              <button
                                className="diffCommit"
                                onClick={() => {
                                  const bi = rows.findIndex(
                                    (r) => r.name === base,
                                  );
                                  if (bi >= 0) {
                                    const pos = (logs[bi] ?? []).findIndex(
                                      (x) => x.oid === item.oid,
                                    );
                                    if (pos >= 0) pick(bi, pos);
                                  }
                                  setRightTab("commit");
                                }}
                              >
                                <span>{item.title}</span>
                                <footer>
                                  <code>{item.oid.slice(0, 7)}</code> ·{" "}
                                  {item.author} · {ago(item.time)}
                                </footer>
                              </button>
                              {baseBranch && (
                                <button
                                  className="miniPick"
                                  disabled={busy}
                                  title={"挑选此提交到 " + b.name}
                                  onClick={() =>
                                    request({
                                      source: baseBranch,
                                      commit: item,
                                      target: b,
                                      action: "pick",
                                    })
                                  }
                                >
                                  <Cherry size={13} />
                                </button>
                              )}
                            </div>
                          );
                        })
                      ) : (
                        <p className="emptyDiff">未缺少 {base} 的提交</p>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
            {rightTab === "commit" && c && (
              <div className="detail">
                <strong>
                  <GitBranch />
                  <span>{b.name}</span>
                  {b.head && <small>HEAD</small>}
                </strong>
                <h2>{c.title}</h2>
                <div className="author">
                  <b>{c.author.slice(0, 1).toUpperCase()}</b>
                  <span>{c.author}</span>
                  <i />
                  {ago(c.time)}
                </div>
                <dl>
                  <dt>提交</dt>
                  <dd>
                    <code>{c.oid.slice(0, 9)}</code>
                    <button onClick={copy} title="复制完整 ID">
                      <Copy size={14} />
                    </button>
                  </dd>
                  <dt>时间</dt>
                  <dd>
                    {new Date(c.time * 1000)
                      .toLocaleString("sv-SE")
                      .slice(0, 16)}
                  </dd>
                  <dt>父提交</dt>
                  <dd>
                    <code>
                      {c.parents
                        .split(" ")
                        .map((p) => p.slice(0, 7))
                        .join(", ") || "无"}
                    </code>
                  </dd>
                </dl>
                <div className="commitActions">
                  <button
                    disabled={busy}
                    onClick={() =>
                      request({
                        source: b,
                        commit: c,
                        target:
                          rows.find((x) => x.head && x !== b) ??
                          rows.find((x) => x !== b) ??
                          b,
                        action: "pick",
                      })
                    }
                  >
                    <Cherry size={14} />
                    挑选
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      request({
                        source: b,
                        commit: c,
                        target: b,
                        action: "revert",
                      })
                    }
                  >
                    <Undo2 size={14} />
                    回滚
                  </button>
                  <button
                    disabled={busy}
                    onClick={() => manage({ branch: b, base: c, op: "create" })}
                  >
                    <Plus size={14} />
                    分支
                  </button>
                </div>
              </div>
            )}
            {rightTab === "commit" && mode !== "history" && (
              <>
                <h4>最近提交</h4>
                {commits}
              </>
            )}
          </aside>
          </>
        )}
      </section>
      <div className="status">
        <GitBranch />
        {rows.find((r) => r.head)?.name || "HEAD 分离"}
        {remoteInfo?.upstream && (
          <>
            <em />
            <Cloud size={13} />
            {remoteInfo.upstream}
            {(remoteInfo.ahead > 0 || remoteInfo.behind > 0) && (
              <span>
                {remoteInfo.ahead > 0 ? ` ↑${remoteInfo.ahead}` : ""}
                {remoteInfo.behind > 0 ? ` ↓${remoteInfo.behind}` : ""}
              </span>
            )}
          </>
        )}
        <em />
        画布 {order.length} / {rows.length} 个分支
        {workCount > 0 && (
          <>
            <em />
            未提交更改 {workCount}
          </>
        )}
        <i />
        <u />
        {repo ? "本地仓库" : "未打开仓库"}
        <em />
        GitCanvas
      </div>
      {pushChoices.length > 0 && (
        <Modal title="确认推送目标" busy={busy} close={() => setPushChoices([])}>
          <p>本地分支 {pushChoices[0].branch} · {pushChoices[0].head.slice(0,8)}</p>
          {pushChoices.map(target => (
            <button key={target.remote} disabled={busy} onClick={() => {
              setPushChoices([]);
              void quickRemote("push", target);
            }}>
              推送到 {target.remote}/{target.destination}{target.track ? " 并设置上游" : ""}
            </button>
          ))}
        </Modal>
      )}
      {remoteEdit && (
        <RemoteDialog
          repo={repo}
          branch={remoteEdit.branch}
          op={remoteEdit.op}
          close={() => setRemoteEdit(null)}
          refresh={(target, message) => load(repo, target, false, message)}
        />
      )}
      {edit && (
        <BranchDialog
          repo={repo}
          rows={rows}
          edit={edit}
          close={() => manage(null)}
          refresh={(name, message) => load(repo, name, false, message)}
        />
      )}
      {change && (
        <ChangeDialog
          repo={repo}
          rows={rows}
          change={change}
          close={() => request(null)}
          refresh={(name, message) => load(repo, name, false, message)}
          resolveConflict={(req) => setConflictReq(req)}
        />
      )}
      {pair && (
        <Merge
          pair={pair}
          repo={repo}
          close={() => merging(null)}
          refresh={(success) => load(repo, pair.target.name, success)}
          resolveConflict={(req) => setConflictReq(req)}
        />
      )}
      {pushOpen && repo && (
        <PushDialog
          repo={repo}
          remote={remoteInfo?.remotes[0]?.name ?? "origin"}
          close={() => setPushOpen(false)}
          refresh={(target, message) => load(repo, target, false, message)}
        />
      )}
      {conflictReq && (
        <ConflictMerge
          request={conflictReq}
          close={() => setConflictReq(null)}
          done={(msg) => void load(repo, conflictReq.target, false, msg)}
        />
      )}
      {ctxMenu && (
        <ContextMenu menu={ctxMenu} close={() => setCtxMenu(null)} />
      )}
      {busy && busyText && (
        <div className="loadingToast" role="progressbar">
          <Loader2 size={15} className="spin" />
          <span>{busyText}</span>
        </div>
      )}
      {notice && !busy && <div role="status">{notice}</div>}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
