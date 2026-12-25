import { BranchFiles } from "./components/canvas/BranchFiles";
import { useUpdates } from "./components/repo/Updates";
import { BatchPreview } from "./components/git/BatchPreview";
import { useWorkStatus } from "./hooks/useWorkStatus";
import { mergeLabel } from "./lib/workModel";
import { ScanDialog } from "./components/repo/ScanDialog";
import { CreateDialog, CloneDialog, ConnectionDialog } from "./components/repo/Connections";
import { RemoteCompare, useTracking } from "./components/git/RemoteCompare";
import {
  PullDialog,
  type PullOptions,
  type PullPreloaded,
  type PullPreview,
  type PullStrategy,
} from "./components/git/PullDialog";
import { each, repositoryReads, type HistoryQuery } from "./lib/repository";
import { createRoot } from "react-dom/client";
import { useState, useEffect, useRef, useMemo, useCallback } from "react";
import { isTauri } from "@tauri-apps/api/core";
import { invoke } from "./lib/gitInvoke";
import { open } from "@tauri-apps/plugin-dialog";
import {
  GitBranch,
  FolderOpen,
  FolderSearch,
  PanelRight,
  Search,
  SlidersHorizontal,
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
  CloudDownload,
  Settings2,
  ArrowDownToLine,
  ArrowUpFromLine,
  FileDiff,
  Pencil,
  Trash2,
  GitBranchPlus,
  Download,
  Loader2,
  Settings,
  User,
  Calendar,
  ArrowUpDown,
  ArrowUpRight,
  ArrowDownLeft,
  Tag,
  Code2,
} from "lucide-react";
import type { AlignMode } from "./lib/tree";
import {
  applySettings,
  loadSettings,
  SettingsDialog,
  type AppSettings,
} from "./components/repo/Settings";
import {
  CustomSelect,
  MultiSelect,
  DateRangePicker,
  dateFilterBounds,
  emptyDateFilter,
  type DateFilter,
} from "./components/common/CustomSelect";
import { HistoryView } from "./components/history/HistoryView";
import { IdeView } from "./components/ide/IdeView";
import { CommitFilesTree } from "./components/canvas/CommitFilesTree";
import { Merge, type Pair } from "./components/git/Merge";
import {
  Modal,
  BranchDialog,
  ChangeDialog,
  ProjectAvatar,
  Projects,
  type Change,
  OperationError,
  type Edit,
} from "./components/git/Actions";
import {
  PushDialog,
  type PushTarget,
  RemoteDialog,
  type RemoteBranch,
  type RemoteInfo,
} from "./components/git/Remote";
import { WorkView } from "./components/work/WorkView";
import { ConflictMerge, type ConflictRequest } from "./components/git/ConflictMerge";
import { ContextMenu, type ContextMenuState } from "./components/common/ContextMenu";
import Board from "./components/canvas/Board";
import {
  parse,
  colors,
  ago,
  defaultBase,
  type Branch,
  type BranchDiff,
  type BranchStatus,
  type Commit,
} from "./lib/data";
import "./styles/style.css";
import "./styles/connections.css";

function restore(repo: string, rows: Branch[]) {
  const names: string[] = JSON.parse(
    localStorage.getItem("tree:" + repo) ?? "[]",
  );
  const keep = names
    .map((name) => rows.findIndex((b) => b.name === name))
    .filter((i) => i >= 0);
  if (keep.length) return keep;
  const def = defaultBase(rows);
  const defIdx = rows.findIndex((b) => b.name === def);
  return rows.length ? [defIdx >= 0 ? defIdx : 0] : [];
}
function restoreBase(repo: string, rows: Branch[]) {
  const saved = localStorage.getItem("base:" + repo);
  if (saved && rows.some((r) => r.name === saved)) return saved;
  return defaultBase(rows);
}
const reads = repositoryReads(
  async (path, oid, query) => {
    const raw = await invoke<string>("history", {
      path,
      oid,
      since: query?.since ?? null,
      until: query?.until ?? null,
      limit: query?.limit ?? null,
    });
    const trimmed = raw.trimEnd();
    return trimmed ? trimmed.split("\n").filter(Boolean).map(parse) : [];
  },
  (path, base, target) => invoke<[number, number, BranchStatus["stats"]]>("compare_tips", { path, base, target }),
);

function App() {
  const [pullOpen, setPullOpen] = useState<{
    initial?: { remote: string; name: string; cached?: string };
    preloaded?: PullPreloaded;
  }>();
  const [createOpen, setCreateOpen] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [connectionsOpen, setConnectionsOpen] = useState(false);
  const [comparison, setComparison] = useState<{local:Branch;remote:RemoteBranch}>();
  const [introduced, setIntroduced] = useState<Set<string>>(new Set());
  useEffect(() => {
    if (!introduced.size) return;
    const timer=setTimeout(()=>setIntroduced(new Set()),5500);
    return ()=>clearTimeout(timer);
  }, [introduced]);
  const remoteBusy = useRef(false);
  const [remoteError, setRemoteError] = useState<{op: "push" | "fetch" | "pull"; detail: string; remote?:string}>();
  const [pushChoices, setPushChoices] = useState<PushTarget[]>([]);
  const generation = useRef(0);

  const remoteRequest = useRef(0);
  const activeRepo = useRef("");
  const [scanRoot, setScanRoot] = useState("");
  const [saved, setSaved] = useState<string[]>(() =>
    JSON.parse(localStorage.getItem("savedRepositories") ?? "[]"),
  );
  function saveRepositories(paths: string[]) {
    localStorage.setItem("savedRepositories", JSON.stringify(paths));
    setSaved(paths);
  }
  async function chooseScanRoot() {
    try {
      const root = await open({ directory: true, multiple: false, title: "选择扫描目录" });
      if (root) setScanRoot(root);
    } catch (e) {
      say(String(e));
    }
  }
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
    [pushPreview, setPushPreview] = useState<PushTarget>(),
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
  const [compareError, setCompareError] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [diffError, setDiffError] = useState("");
  const [outsideLog, setOutsideLog] = useState<Commit>();
  const [diff, setDiff] = useState<BranchDiff | null>(null);
  const [remoteInfo, setRemoteInfo] = useState<RemoteInfo | null>(null);
  const [branchTracks, setBranchTracks] = useState<
    Record<string, { name: string; upstream: string; ahead: number; behind: number }>
  >({});
  const [unpushed, setUnpushed] = useState<Set<string>>(() => new Set());
  const [inProgress, setInProgress] = useState<string | null>(null);
  const [confirmAbort, setConfirmAbort] = useState(false);
  const autoFetchedRepos = useRef<Set<string>>(new Set());
  const [undoInfo, setUndoInfo] = useState<{
    branch: string;
    can_undo: boolean;
    undo_title: string;
    undo_count: number;
    can_redo: boolean;
    redo_title: string;
    redo_count: number;
  } | null>(null);
  const {workSnap, workError, workTime, workLoading, reloadWork} = useWorkStatus(repo);
  const [rightTab, setRightTab] = useState<"compare" | "commit">("compare");
  const [left, L] = useState(true),
    [right, R] = useState(() => {
      const saved = localStorage.getItem("rightPanel");
      return saved === null ? window.innerWidth > 1100 : saved === "open";
    }),
    [mode, M] = useState<"canvas" | "history" | "work" | "ide">("canvas"),
    [ideRequest,setIdeRequest]=useState<{repo:string;branch:string;file:string}>(),
    [ideMounted, setIdeMounted] = useState(false),
    [query, Q] = useState("");
  function toggleRight(open: boolean) {
    localStorage.setItem("rightPanel", open ? "open" : "closed");
    R(open);
  }
  function showPanel(tab: "compare" | "commit") {
    setRightTab(tab);
    if (localStorage.getItem("rightPanel") !== "closed") R(true);
  }
  useEffect(() => {
    const narrow = matchMedia("(max-width: 1100px)");
    const resize = () => {
      if (localStorage.getItem("rightPanel") === null) R(!narrow.matches);
    };
    narrow.addEventListener("change", resize);
    return () => narrow.removeEventListener("change", resize);
  }, []);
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
  const [historyRemote, setHistoryRemote] = useState<{
    branch: RemoteBranch;
    commits: Commit[];
    loading: boolean;
  } | null>(null);
  const historyRemoteReq = useRef(0);
  const [patches, setPatches] = useState<Record<string, string>>({});
  const [batch, setBatch] = useState<{
    source: Branch;
    target: Branch;
    commits: Commit[];
  } | null>(null);
  const [batchError, setBatchError] = useState("");
  const [retryBatch, setRetryBatch] = useState<typeof batch>(null);
  const log = logs[selected] ?? [];
  const [idx, I] = useState(0),
    [notice, say] = useState(""),
    [busy, B] = useState(false),
    [busyText, setBusyText] = useState("");
  const incoming = useTracking(repo, remoteInfo, rows, order);
  const current = rows.find(row=>row.head);
  const compareBase = rows.find(row => row.name === base);
  const b = rows[selected],
    c = outsideLog ?? log[idx];
  async function load(
    p: string,
    target?: string,
    success = false,
    message?: string,
    refreshed?: (branches: Branch[]) => void,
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
      await each(visible, async (i) => {
        freshLogs[i] = await reads.history(p, result[i].oid, historyQueryRef.current);
      }, () => ticket === generation.current);

      if (ticket !== generation.current) return;
      activeRepo.current = p;

      ++remoteRequest.current;
      setIntroduced(new Set());
      setPushPreview(undefined);
      setPushChoices([]);
      setRemoteInfo(null);

      setCompare({});
      setDiff(null);
      remember((old) => [p, ...old.filter((v) => v !== p)].slice(0, 12));
      path(p);
      list(result);
      refreshed?.(result);
      setLogs(freshLogs);
      if (!sameRepo) setPatches({});
      setBase(restoreBase(p, result));
      setOrder(visible);
      select(visible.find((i) => result[i].name === target) ?? visible[0]);
      setOutsideLog(undefined);
      setHistoryRemote(null);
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
  async function reloadInProgress(p = repo) {
    if (!p) {
      setInProgress(null);
      return;
    }
    try {
      setInProgress(await invoke<string | null>("repo_in_progress", { path: p }));
    } catch {
      setInProgress(null);
    }
  }
  useEffect(() => {
    void reloadWork();
    void reloadRemote(repo);
    void reloadUndo(repo);
    void reloadInProgress(repo);
  }, [repo, rows]);
  useEffect(() => {
    if (repo) void reloadInProgress(repo);
  }, [workError, workSnap]);
  async function runAbortOperation() {
    if (!repo || busy) return;
    setConfirmAbort(false);
    B(true);
    setBusyText("正在终止未完成的操作…");
    try {
      const msg = await invoke<string>("abort_operation", { path: repo });
      await Promise.all([load(repo, undefined, false, msg), reloadWork(), reloadInProgress(repo)]);
    } catch (e) {
      say(String(e));
    } finally {
      B(false);
      setBusyText("");
    }
  }
  // External checkouts and commits also invalidate canvas and push targets.
  useEffect(() => {
    if (!repo || !workSnap || workError || busy || document.querySelector("dialog[open]")) return;
    if (current?.name !== workSnap.branch || current.oid !== workSnap.head) {
      void load(repo, workSnap.branch);
    }
  }, [workSnap]);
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
      if (isTyping(e.target) || !repo || busy || document.querySelector("dialog[open]")) return;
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
  async function quickPull(
    initial?: { remote: string; name: string; cached?: string },
    afterStash = false,
  ) {
    if (activeRepo.current !== repo) return;
    if (!repo || busy || remoteBusy.current) {
      if (!repo) say("请先打开本地仓库");
      return;
    }
    remoteBusy.current = true;
    B(true);
    setBusyText(initial?.cached ? "正在合并已获取的远程分支…" : "正在拉取远程代码…");
    let keptToken: number | undefined;
    try {
      const opt = await invoke<PullOptions>("pull_options", { path: repo });
      if (activeRepo.current !== repo) return;
      const remote = initial?.remote || opt.remote || opt.remotes[0] || "";
      if (!remote) throw Error("此仓库还没有配置远程仓库。");
      const upstream = remote === opt.remote ? opt.branch : "";
      const branch = initial?.name || upstream || opt.current;
      const strategy: PullStrategy = initial?.cached ? "merge" : opt.strategy;
      const plan = await invoke<PullPreview>("pull_preview", {
        path: repo,
        request: {
          current: opt.current,
          head: opt.head,
          remote,
          branch,
          strategy,
          cached: initial?.cached,
        },
      });
      if (activeRepo.current !== repo) {
        void invoke("pull_cancel", { token: plan.token }).catch(() => {});
        return;
      }
      if (plan.incoming === 0) {
        void invoke("pull_cancel", { token: plan.token }).catch(() => {});
        await Promise.all([reloadRemote(repo), reloadTracking(repo)]);
        say(
          afterStash
            ? `${opt.current} 已是最新，已自动储藏工作区修改，请到「工作区 → 恢复」自行恢复文件`
            : `${opt.current} 已是最新，无需拉取`,
        );
        return;
      }
      if (plan.files.length > 0 || !plan.result) {
        keptToken = plan.token;
        setPullOpen({
          initial,
          preloaded: {
            options: opt,
            remote,
            branch,
            strategy,
            preview: plan,
            autoEdit: plan.files.length > 0,
          },
        });
        return;
      }
      const msg = await invoke<string>("pull_apply", { token: plan.token });
      const ids = plan.commits
        ? plan.commits.trimEnd().split("\n").filter(Boolean).map(parse).map((c) => c.oid)
        : [];
      const finalMsg = afterStash
        ? `${msg} · 已自动储藏修改，请到「工作区 → 恢复」自行恢复文件`
        : msg;
      await load(repo, opt.current, false, finalMsg, (fresh) => {
        const head = fresh.find((row) => row.head && row.name === opt.current);
        if (head && ids.length) setIntroduced(new Set([...ids, head.oid]));
      });
    } catch (e) {
      if (activeRepo.current !== repo) return;
      if (keptToken !== undefined) {
        void invoke("pull_cancel", { token: keptToken }).catch(() => {});
      }
      setRemoteError({ op: "pull", detail: String(e), remote: initial?.remote });
    } finally {
      remoteBusy.current = false;
      B(false);
      setBusyText("");
    }
  }
  const [batchUpdate, setBatchUpdate] = useState<{
    repo: string;
    targets: { name: string; oid: string; head: boolean; upstream: string }[];
    results?: string[];
    error?: string;
  }>();

  function previewUpdate(list: Branch[] = rows) {
    if (!list.length) return;
    const tracking = new Map(remoteInfo?.tracking);
    const targets = list.map(({ name, oid, head }) => ({
      name,
      oid,
      head,
      upstream: tracking.get(name) ?? "",
    }));
    setBatchUpdate({ repo, targets });
  }

  async function updateChecked() {
    if (!batchUpdate || batchUpdate.repo !== repo || activeRepo.current !== repo ||
        busy || remoteBusy.current) return;
    remoteBusy.current = true;
    B(true);
    setBusyText("正在获取远程提交并更新分支…");
    try {
      const results = await invoke<string[]>("update_branches", {
        path: repo, targets: batchUpdate.targets,
      });
      if (activeRepo.current === repo) setBatchUpdate({ ...batchUpdate, results });
    } catch (e) {
      if (activeRepo.current === repo) setBatchUpdate({ ...batchUpdate, error: String(e) });
    } finally {
      if (activeRepo.current === repo) await load(repo, b?.name);
      remoteBusy.current = false;
      B(false);
      setBusyText("");
    }
  }

  async function quickRemote(
    op: "fetch" | "push",
    choice?: PushTarget,
    fetchName?: string,
    branchName?: string,
  ) {
    if (activeRepo.current !== repo) return;
    if (!repo || busy || remoteBusy.current) {
      if (!repo) say("请先打开本地仓库");
      return;
    }
    remoteBusy.current = true;
    B(true);
    setBusyText(
      op === "fetch"
        ? "正在获取远程分支更新…"
        : choice
          ? `正在推送 ${choice.branch} 到 ${choice.remote}/${choice.destination}…`
          : `正在检查 ${branchName ?? rows.find((r) => r.head)?.name ?? "当前分支"} 的推送目标…`,
    );
    try {
      const target = choice;
      if (op === "push" && !target) {
        const expectedBranch = branchName ?? rows.find((r) => r.head)?.name;
        const options = await invoke<PushTarget[]>("push_targets", {
          path: repo,
          branch: branchName ?? null,
        });
        if (activeRepo.current !== repo) return;
        if (!options.length || options[0].branch !== expectedBranch) {
          throw Error("分支状态已变化，请刷新后重试");
        }
        if (options.length === 1) setPushPreview(options[0]);
        else setPushChoices(options);
        return;
      }
      const msg = target ? await invoke<string>("push_branch", {path:repo,target}) : await invoke<string>("remote_action", {
        path: repo,
        op,
        remote: fetchName ?? remoteInfo?.remotes[0]?.name ?? "origin",
        branch: "",
        local: "",
      });
      await load(repo, rows.find((r) => r.head)?.name, false, msg);
    } catch (e) {
      if (activeRepo.current !== repo) return;
      await load(repo, rows.find(r => r.head)?.name);
      if (activeRepo.current === repo) setRemoteError({ op, detail: String(e), remote:fetchName });
    } finally {
      remoteBusy.current = false;
      B(false);
      setBusyText("");
    }
  }
  function startResize(side: "left" | "right", e: React.PointerEvent<HTMLDivElement>) {
    e.preventDefault();
    const startX = e.clientX;
    const panel = side === "left" ? e.currentTarget.previousElementSibling : e.currentTarget.nextElementSibling;
    const startW = panel?.getBoundingClientRect().width ?? (side === "left" ? leftW : rightW);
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
          label: "拉取远程代码 (Pull)",
          icon: <ArrowDownToLine size={14} />,
          disabled: busy,
          onClick: () => {
            if (row.head) {
              void quickPull();
            } else {
              const rb = remoteInfo?.branches.find((b) => b.name === row.name);
              if (rb) setComparison({ local: row, remote: rb });
              else void quickPull();
            }
          },
        },
        {
          label: "推送到远程 (Push)",
          icon: <ArrowUpFromLine size={14} />,
          disabled: busy,
          onClick: () => void quickRemote("push", undefined, undefined, row.name),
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
            chooseBase(row.name);
          },
        },
        ...(headBranch && headBranch.name !== row.name
          ? [
              {
                label: mergeLabel(row.name, headBranch.name),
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
                label: mergeLabel(row.name, baseBranch.name),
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
          onClick: () => quickRemote("fetch", undefined, rb.remote),
        },
        {
          label: "复制分支名称",
          icon: <Copy size={14}/>,
          onClick: () => navigator.clipboard.writeText(rb.full).then(()=>say("已复制 "+rb.full)).catch(()=>say("无法访问剪贴板")),
        },
        { divider: true },
        {
          label: `拉取最新并合入 ${current?.name ?? "当前分支"}`,
          icon: <ArrowDownToLine size={14} />,
          disabled: busy || !current,
          onClick: () => void quickPull(rb),
        },
        {
          label: mergeLabel(rb.full, current?.name ?? "当前分支"),
          icon: <GitMerge size={14} />,
          disabled: busy || !current,
          onClick: () => void quickPull({ remote: rb.remote, name: rb.name, cached: rb.oid }),
        },
        {
          label: "与当前分支比较",
          icon: <GitCompareArrows size={14} />,
          disabled: busy || !current,
          onClick: () => current && setComparison({ local: current, remote: rb }),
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
  function pickTarget(src: Branch) {
    return rows.find(r => r.name === base && r !== src) ??
      rows.find(r => r.head && r !== src) ?? rows.find(r => r !== src) ?? src;
  }
  function openCommitMenu(e: React.MouseEvent, lane: number, commit: Commit) {
    e.preventDefault();
    const src = rows[lane];
    if (!src) return;
    const target = pickTarget(src);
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
          label: "撤销提交 (Revert)",
          icon: <Undo2 size={14} />,
          disabled: busy,
          onClick: () =>
            request({ source: src, commit, target: src, action: "revert" }),
        },
        {
          label: "恢复整个分支到此版本",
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
  // Fetch each visible patch once per repository session, independently of history loading.
  useEffect(() => {
    if (!repo || order.length < 2) return;
    const ids = [...new Set(order.flatMap(i => (logs[i] ?? []).map(c => c.oid)))]
      .filter(id => !(id in patches));
    if (!ids.length) return;
    let live = true;
    invoke<Record<string, string>>("patch_ids", {path: repo, ids})
      .then(map => {
        if (live) setPatches(old => ({
          ...old,
          ...Object.fromEntries(ids.map(id => [id, map[id] ?? ""])),
        }));
      })
      .catch(() => {
        if (live) say("无法计算补丁，暂时仅按相同提交 ID 对齐");
      });
    return () => { live = false; };
  }, [repo, logs, order, patches]);

  async function runBatchPick() {
    if (!batch || busy || !repo || activeRepo.current !== repo) return;
    const {source, target, commits} = batch;
    setBatch(null);
    setRetryBatch(null);
    B(true);
    setBusyText(`正在批量挑选 ${commits.length} 个提交到 ${target.name}…`);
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
      if (activeRepo.current !== repo) return;
      const failure = e as { message?: string; resume?: [number, string] };
      let refreshed = false;
      await load(repo, target.name, false, undefined, branches => {
        refreshed = true;
        if (!failure?.resume) return;
        const [done, tip] = failure.resume;
        const next = branches.find(row => row.name === target.name);
        if (next?.head && next.oid === tip &&
            branches.some(row => row.name === source.name && row.oid === source.oid)) {
          setRetryBatch({source, target: next, commits: commits.slice(done)});
        }
      });
      if (activeRepo.current === repo) {
        const warning = refreshed ? "" : "\n画布刷新失败，请先手动刷新并核对目标分支。";
        setBatchError((failure?.message || String(e)) + warning);
      }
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
    setCompareError("");
    setCompare({});
    const tip = rows.find(r => r.name === base)!.oid;
    reads.statuses(repo, tip, rows, order, setCompare, () => live)
      .catch((e) => {
        if (live) setCompareError(String(e));
      });
    return () => {
      live = false;
    };
  }, [repo, rows, base, order]);
  useEffect(() => {
    let live = true;
    setDiffError("");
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
        missing: [], files:0, equivalent:[], applied: [],
      });
      return;
    }
    setDiff(null);
    invoke<{
      base: string;
      target: string;
      ahead: number;
      behind: number;
      extra: string;
      missing: string;
      files:number; equivalent:string[]|null; applied?:string[]; tips:[string,string];
    }>("branch_diff", { path: repo, base, target: current.name })
      .then((res) => {
        if (!live) return;
        if (res.tips[0] !== rows.find(r=>r.name===base)?.oid || res.tips[1] !== current.oid)
          throw Error("分支已移动，请刷新仓库后重新对比");
        setDiff({
          files:res.files, equivalent:res.equivalent, applied:res.applied ?? [],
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
        if (live) setDiffError(String(e));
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
      await each(missing, async (i) => {
        try {
          const items = await reads.history(repo, rows[i].oid, historyQueryRef.current);
          if (live) setLogs((old) => ({ ...old, [i]: items }));
        } catch (e) {
          if (live) say(String(e));
        }
      }, () => live);
    }
    read();
    return () => {
      live = false;
    };
  }, [repo, rows, order]);
  function chooseBase(name:string) {
    const idx=rows.findIndex(r=>r.name===name);
    if(idx<0) return;
    if(name===base){ if(!order.includes(idx)) setOrder([idx,...order]); return; }
    setBase(name);
    setDiff(null);
    setCompare({});
    if(!order.includes(idx)) setOrder([idx,...order]);
    say(`基准已切换至 ${name} · 仅改变对比，不切换检出分支`);
  }
  function pick(i: number, index = 0) {
    select(i);
    setOutsideLog(undefined);
    I(index);
    if (!order.includes(i)) setOrder([...order, i]);
  }
  function showComparedCommit(branch: number, item: Commit) {
    if (branch < 0) return;
    const index = (logs[branch] ?? []).findIndex(c => c.oid === item.oid);
    pick(branch, index);
    if (index < 0) setOutsideLog(item);
    showPanel("commit");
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
  const [settings, setSettings] = useState<AppSettings>(() => loadSettings());
  const updates = useUpdates();
  const [showUpdates, setShowUpdates] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  useEffect(() => {
    applySettings(settings);
    localStorage.setItem("gitcanvas:settings", JSON.stringify(settings));
  }, [settings]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === ",") {
        e.preventDefault();
        setSettingsOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function reloadTracking(p = repo) {
    if (!p) {
      setBranchTracks({});
      setUnpushed(new Set());
      return;
    }
    try {
      const [list, oids] = await Promise.all([
        invoke<
          Array<{ name: string; upstream: string; ahead: number; behind: number }>
        >("branch_tracking", { path: p }),
        invoke<string[]>("unpushed_commits", { path: p }).catch(() => []),
      ]);
      const map: Record<
        string,
        { name: string; upstream: string; ahead: number; behind: number }
      > = {};
      for (const item of list) map[item.name] = item;
      setBranchTracks(map);
      setUnpushed(new Set(oids));
    } catch {
      setBranchTracks({});
      setUnpushed(new Set());
    }
  }
  useEffect(() => {
    void reloadTracking(repo);
  }, [repo, rows, remoteInfo]);
  useEffect(() => {
    if (!repo || autoFetchedRepos.current.has(repo)) return;
    autoFetchedRepos.current.add(repo);
    // Silently fetch once on repo open to detect remote updates for pull/push badges
    invoke<string>("remote_action", {
      path: repo,
      op: "fetch",
      remote: "",
      branch: "",
      local: "",
    })
      .then(() => {
        if (activeRepo.current === repo) {
          void reloadRemote(repo);
          void reloadTracking(repo);
        }
      })
      .catch(() => {});
  }, [repo]);

  // Unified canvas & filter toolbar state
  const [alignMode, setAlignMode] = useState<AlignMode>("compare");
  const [filterText, setFilterText] = useState("");
  const [filterRegex, setFilterRegex] = useState(false);
  const [filterCase, setFilterCase] = useState(false);
  const [filterAuthors, setFilterAuthors] = useState<string[]>([]);
  const [dateFilter, setDateFilter] = useState<DateFilter>(emptyDateFilter);
  const [repoAuthors, setRepoAuthors] = useState<string[]>([]);
  const toolbarPopRef = useRef<HTMLDivElement>(null);
  const [toolbarW, setToolbarW] = useState(0);
  const [toolbarMoreOpen, setToolbarMoreOpen] = useState(false);

  const toolbarRef = useCallback((el: HTMLDivElement | null) => {
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      setToolbarW(entry.contentRect.width);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const toolbarCompact =
    mode === "canvas" ? toolbarW < 840 : toolbarW < 420;

  useEffect(() => {
    if (!toolbarCompact) setToolbarMoreOpen(false);
  }, [toolbarCompact]);

  useEffect(() => {
    if (!toolbarMoreOpen) return;
    const onDown = (e: PointerEvent) => {
      if (!toolbarPopRef.current?.contains(e.target as Node)) {
        setToolbarMoreOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setToolbarMoreOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [toolbarMoreOpen]);

  const historyQuery = useMemo<HistoryQuery>(() => {
    if (dateFilter.preset === "all") return { limit: 1000 };
    const { min, max } = dateFilterBounds(dateFilter);
    return {
      since: min > 0 ? min : undefined,
      until: max > 0 ? max : undefined,
      limit: 500,
    };
  }, [dateFilter]);
  const historyQueryRef = useRef<HistoryQuery>(historyQuery);
  historyQueryRef.current = historyQuery;

  // Scan ALL authors across full git history regardless of date filter.
  useEffect(() => {
    if (!repo) {
      setRepoAuthors([]);
      return;
    }
    let live = true;
    invoke<string[]>("repo_authors", { path: repo })
      .then((list) => {
        if (live) setRepoAuthors(list);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [repo, rows]);

  // Reload visible branch histories & remote history whenever the date range changes.
  const prevDateFilterRef = useRef<DateFilter>(dateFilter);
  useEffect(() => {
    const prev = prevDateFilterRef.current;
    if (
      prev.preset === dateFilter.preset &&
      prev.from === dateFilter.from &&
      prev.to === dateFilter.to
    ) {
      return;
    }
    prevDateFilterRef.current = dateFilter;
    if (!repo || !rows.length) return;
    let live = true;
    const indices = new Set<number>(order);
    if (rows[selected]) indices.add(selected);
    const listToReload = [...indices].filter((i) => rows[i]);
    const nextLogs: Record<number, Commit[]> = {};
    void each(
      listToReload,
      async (i) => {
        try {
          nextLogs[i] = await reads.history(repo, rows[i].oid, historyQuery);
        } catch {
          nextLogs[i] = [];
        }
      },
      () => live,
    ).then(() => {
      if (live) setLogs(nextLogs);
    });
    if (historyRemote) {
      const rb = historyRemote.branch;
      const reqId = ++historyRemoteReq.current;
      setHistoryRemote((old) => (old ? { ...old, loading: true } : null));
      reads
        .history(repo, rb.oid, historyQuery)
        .then((items) => {
          if (reqId === historyRemoteReq.current && activeRepo.current === repo) {
            setHistoryRemote({ branch: rb, commits: items, loading: false });
          }
        })
        .catch(() => {
          if (reqId === historyRemoteReq.current) {
            setHistoryRemote((old) => (old ? { ...old, loading: false } : null));
          }
        });
    }
    return () => {
      live = false;
    };
  }, [repo, dateFilter, historyQuery]);

  function sortByAhead() {
    const sorted = [...order].sort((a, b) => {
      const ra = rows[a],
        rb = rows[b];
      if (ra.name === base) return -1;
      if (rb.name === base) return 1;
      const sa = compare[ra.name] ?? { ahead: 0, behind: 0 };
      const sb = compare[rb.name] ?? { ahead: 0, behind: 0 };
      if (sb.ahead !== sa.ahead) return sb.ahead - sa.ahead;
      if (sa.behind !== sb.behind) return sa.behind - sb.behind;
      return a - b;
    });
    setOrder(sorted);
  }

  async function openLocalHistory(i: number) {
    const row = rows[i];
    if (!row || !repo) return;
    setHistoryRemote(null);
    select(i);
    setOutsideLog(undefined);
    I(0);
    M("history");
    if (!logs[i]) {
      try {
        const items = await reads.history(repo, row.oid, historyQueryRef.current);
        if (activeRepo.current === repo) {
          setLogs((old) => ({ ...old, [i]: items }));
        }
      } catch (e) {
        say(String(e));
      }
    }
  }
  async function openRemoteHistory(rb: RemoteBranch) {
    if (!repo) return;
    const reqId = ++historyRemoteReq.current;
    setOutsideLog(undefined);
    I(0);
    M("history");
    setHistoryRemote({ branch: rb, commits: [], loading: true });
    try {
      const items = await reads.history(repo, rb.oid, historyQueryRef.current);
      if (reqId === historyRemoteReq.current && activeRepo.current === repo) {
        setHistoryRemote({ branch: rb, commits: items, loading: false });
      }
    } catch (e) {
      if (reqId === historyRemoteReq.current) {
        setHistoryRemote({ branch: rb, commits: [], loading: false });
        say(String(e));
      }
    }
  }
  const allAuthors = useMemo(() => {
    const ordered: string[] = [];
    const seen = new Set<string>();
    for (const a of repoAuthors) {
      if (a && !seen.has(a)) {
        seen.add(a);
        ordered.push(a);
      }
    }
    const extra: string[] = [];
    const lists =
      mode === "history" && historyRemote
        ? [historyRemote.commits]
        : Object.values(logs);
    for (const list of lists) {
      for (const c of list) {
        if (c.author && !seen.has(c.author)) {
          seen.add(c.author);
          extra.push(c.author);
        }
      }
    }
    extra.sort((a, b) => a.localeCompare(b));
    return [...ordered, ...extra];
  }, [repoAuthors, logs, mode, historyRemote]);

  const hasFilter = !!(
    filterText.trim() ||
    filterAuthors.length > 0 ||
    dateFilter.preset !== "all"
  );

  const filterMatched = useMemo(() => {
    if (!hasFilter) return null;
    const text = filterText.trim();
    let re: RegExp | null = null;
    if (text && filterRegex) {
      try {
        re = new RegExp(text, filterCase ? "" : "i");
      } catch {
        re = null;
      }
    }
    const authorSet = filterAuthors.length ? new Set(filterAuthors) : null;
    const { min: minTime, max: maxTime } = dateFilterBounds(dateFilter);
    const hits = new Set<string>();
    const lists =
      mode === "history" && historyRemote
        ? [historyRemote.commits]
        : Object.values(logs);
    for (const list of lists) {
      for (const c of list) {
        if (authorSet && !authorSet.has(c.author)) continue;
        if (minTime > 0 && c.time < minTime) continue;
        if (maxTime > 0 && c.time > maxTime) continue;
        if (text) {
          const hay = `${c.title} ${c.oid} ${c.author}`;
          if (filterRegex) {
            if (!re || !re.test(hay)) continue;
          } else if (filterCase) {
            if (!hay.includes(text)) continue;
          } else if (!hay.toLowerCase().includes(text.toLowerCase())) {
            continue;
          }
        }
        hits.add(c.oid);
      }
    }
    return hits;
  }, [
    hasFilter,
    filterText,
    filterRegex,
    filterCase,
    filterAuthors,
    dateFilter,
    logs,
    mode,
    historyRemote,
  ]);

  const activeFilterCount =
    (filterText.trim() ? 1 : 0) +
    (filterAuthors.length > 0 ? 1 : 0) +
    (dateFilter.preset !== "30d" ? 1 : 0);

  const alignControls = (
    <>
      <div className="alignSwitch">
        <button
          className={alignMode === "compare" ? "chosen" : ""}
          onClick={() => setAlignMode("compare")}
          title="按分支对比对齐"
        >
          对比对齐
        </button>
        <button
          className={alignMode === "topo" ? "chosen" : ""}
          onClick={() => setAlignMode("topo")}
          title="按 Git 拓扑时间顺序"
        >
          拓扑顺序
        </button>
      </div>
      <button
        className="toolbarGhostBtn"
        title="按领先程度排列画布分支"
        disabled={order.some((i) => !compare[rows[i]?.name])}
        onClick={sortByAhead}
      >
        <ArrowUpDown size={13} />
        排序
      </button>
    </>
  );

  const searchControl = (
    <div className="filterSearchBox">
      <Search size={13} />
      <input
        value={filterText}
        placeholder="筛选提交…"
        onChange={(e) => setFilterText(e.target.value)}
      />
      {filterText && (
        <button
          className="filterMiniBtn"
          title="清空关键词"
          onClick={() => setFilterText("")}
        >
          <X size={12} />
        </button>
      )}
      <button
        className={"filterToggle " + (filterRegex ? "on" : "")}
        title="正则表达式匹配 (.*)"
        onClick={() => setFilterRegex(!filterRegex)}
      >
        .*
      </button>
      <button
        className={"filterToggle " + (filterCase ? "on" : "")}
        title="区分大小写 (Cc)"
        onClick={() => setFilterCase(!filterCase)}
      >
        Cc
      </button>
    </div>
  );

  const authorAndDateControls = (
    <>
      <MultiSelect
        icon={<User size={13} />}
        values={filterAuthors}
        placeholder="全部用户"
        countPrefix="已选"
        countSuffix="人"
        options={allAuthors.map((a) => ({ value: a, label: a }))}
        onChange={setFilterAuthors}
        title="按提交用户多选筛选"
      />
      <DateRangePicker value={dateFilter} onChange={setDateFilter} />
    </>
  );

  const filterBar = repo ? (
    <div ref={toolbarRef} className="canvasToolbar">
      {mode === "canvas" && (
        <div className="toolbarGroup">
          <CustomSelect
            icon={<Flag size={13} />}
            prefix="基准"
            value={base}
            options={rows.map((r) => ({ value: r.name, label: r.name }))}
            onChange={(val) => chooseBase(val)}
            title="选择基准对比分支"
          />
          <MultiSelect
            icon={<GitCompareArrows size={13} />}
            values={order
              .map((idx) => rows[idx]?.name)
              .filter((n): n is string => !!n && n !== base)}
            placeholder="选择对比分支"
            countPrefix="对比"
            countSuffix="个分支"
            options={rows
              .filter((r) => r.name !== base)
              .map((r) => ({ value: r.name, label: r.name }))}
            onChange={(names) => {
              const baseIdx = rows.findIndex((r) => r.name === base);
              const next = [
                ...(baseIdx >= 0 ? [baseIdx] : []),
                ...names
                  .map((n) => rows.findIndex((r) => r.name === n))
                  .filter((idx) => idx >= 0 && idx !== baseIdx),
              ];
              setOrder(next.length ? next : [selected]);
              const other = next.find((idx) => idx !== baseIdx);
              if (other !== undefined && (selected === baseIdx || !next.includes(selected))) {
                pick(other, 0);
              }
              locate((f) => f + 1);
            }}
            title="在画布中选择要与基准分支并排对比的其他分支"
          />
          {!toolbarCompact && (
            <>
              <em />
              {alignControls}
            </>
          )}
        </div>
      )}
      {mode === "canvas" && <i />}
      {!toolbarCompact ? (
        <div className="toolbarGroup">
          {searchControl}
          {authorAndDateControls}
        </div>
      ) : (
        <div className="toolbarGroup toolbarCompactRight">
          {mode === "history" && searchControl}
          <div ref={toolbarPopRef} className="toolbarMoreWrap">
            <button
              type="button"
              className={
                "toolbarMoreBtn " +
                (toolbarMoreOpen ? "open " : "") +
                (activeFilterCount > 0 ? "active" : "")
              }
              title="展开更多筛选与布局选项"
              onClick={() => setToolbarMoreOpen((v) => !v)}
            >
              <SlidersHorizontal size={13} />
              <span>{mode === "canvas" ? "筛选" : "更多"}</span>
              {activeFilterCount > 0 && (
                <small className="toolbarMoreBadge">{activeFilterCount}</small>
              )}
            </button>
            {toolbarMoreOpen && (
              <div className="toolbarPopover">
                {mode === "canvas" && (
                  <div className="toolbarPopRow">
                    <span className="toolbarPopLabel">布局</span>
                    <div className="toolbarPopItems">{alignControls}</div>
                  </div>
                )}
                {mode === "canvas" && (
                  <div className="toolbarPopRow">
                    <span className="toolbarPopLabel">搜索</span>
                    <div className="toolbarPopItems">{searchControl}</div>
                  </div>
                )}
                <div className="toolbarPopRow">
                  <span className="toolbarPopLabel">筛选</span>
                  <div className="toolbarPopItems">{authorAndDateControls}</div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  ) : null;

  const commits = (
    <div className="timeline">
      {log
        .filter((item) => !filterMatched || filterMatched.has(item.oid))
        .map((item) => {
          const i = log.findIndex((x) => x.oid === item.oid);
          return (
            <button
              key={item.oid}
              className={idx === i ? "current" : ""}
              onClick={() => {
                setOutsideLog(undefined);
                I(i);
                showPanel("commit");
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
          );
        })}
    </div>
  );
  const updateControls = (<>
          {updates.notice && !settingsOpen && <button className="updateNotice" onClick={() => {
            setShowUpdates(true);
            setSettingsOpen(true);
            updates.dismiss();
          }}>{updates.noticeText}</button>}
          <button title="设置 (⌘,)" onClick={() => setSettingsOpen(true)}>
            <Settings size={16} />
          </button>
  </>);
  return (
    <main style={{ "--c": colors[selected % 5] } as React.CSSProperties}>
      <header
        data-tauri-drag-region
        className={isTauri() && navigator.platform.includes("Mac") ? "mac" : ""}
      >
        <div className="headerLeft" data-tauri-drag-region>
          {repo && <button title="分支侧栏" onClick={() => L(!left)}>
            <PanelLeft />
          </button>}
          <Projects
            repo={repo}
            recent={recent}
            saved={saved}
            scan={chooseScanRoot}
            removeSaved={p => saveRepositories(saved.filter(v => v !== p))}
            choose={choose}
            create={() => setCreateOpen(true)}
            clone={()=>setCloneOpen(true)}
            manageRemotes={()=>setConnectionsOpen(true)}
            load={(p) => load(p)}
            forget={(p) => remember((old) => old.filter((v) => v !== p))}
            busy={busy}
          />
        </div>
        {repo && <>
        <div className="headerSpacer" data-tauri-drag-region />
        <div className="headerRight" data-tauri-drag-region>
          {inProgress && (
            <>
              <button
                className="abortMergeBtn"
                disabled={busy}
                onClick={() => setConfirmAbort(true)}
                title={`当前仓库正处于未完成的 ${inProgress} 状态，点击终止并恢复`}
              >
                <X size={15} />
                {inProgress === "rebase"
                  ? "终止变基"
                  : inProgress === "cherry-pick"
                    ? "终止挑选"
                    : inProgress === "revert"
                      ? "终止撤销"
                      : "终止合并"}
              </button>
              <em />
            </>
          )}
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
            onClick={() => void quickPull()}
            title={`拉取 ${remoteInfo?.upstream || "当前上游"} 到 ${rows.find(r => r.head)?.name || "当前分支"} (git pull)`}
          >
            <ArrowDownToLine size={15} />
            拉取
            {(() => {
              const cnt = Math.max(
                remoteInfo?.behind ?? 0,
                current ? (branchTracks[current.name]?.behind ?? 0) : 0,
              );
              return cnt > 0 ? <small className="badge behind">{cnt}</small> : null;
            })()}
          </button>
          <button
            disabled={busy || !repo}
            onClick={() => quickRemote("push")}
            title="预览并推送当前分支到远程 (git push)"
          >
            <ArrowUpFromLine size={15} />
            推送
            {(() => {
              const cnt = Math.max(
                remoteInfo?.ahead ?? 0,
                current ? (branchTracks[current.name]?.ahead ?? 0) : 0,
              );
              return cnt > 0 ? <small className="badge ahead">{cnt}</small> : null;
            })()}
          </button>
          <em />
          <button
            disabled={busy || !repo}
            title={
              navigator.platform.includes("Mac")
                ? "在 Finder 中打开"
                : "在文件管理器中打开"
            }
            onClick={() => {
              if (!repo) return;
              invoke("open_in_file_manager", { path: repo }).catch((e) =>
                say(String(e)),
              );
            }}
          >
            <FolderOpen />
          </button>
          <button disabled={busy} title="刷新" onClick={() => load(repo)}>
            <RefreshCw />
          </button>
          {updateControls}
          <button title={right ? "收起详情" : "展开详情"} onClick={() => toggleRight(!right)}>
            <PanelRight />
          </button>
        </div>
        </>}
      {!repo && <div className="headerRight" style={{gridColumn: 3}}>{updateControls}</div>}
      </header>
      <section>
        {repo && left && (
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
                {workError ? (
                  <small className="badge behind" title={workError}>读取失败</small>
                ) : !workSnap ? (
                  <small>读取中…</small>
                ) : workCount > 0 ? (
                  <small className="workCount">{workCount}</small>
                ) : null}
              </button>
              <button
                className={
                  "workMenuBtn " + (mode === "canvas" ? "activeWork" : "")
                }
                onClick={() => {
                  const def =
                    base && rows.some((r) => r.name === base)
                      ? base
                      : defaultBase(rows);
                  const defIdx = rows.findIndex((r) => r.name === def);
                  if (def) setBase(def);
                  if (defIdx >= 0 && !order.includes(defIdx)) {
                    setOrder([defIdx, ...order]);
                  }
                  M("canvas");
                  locate((f) => f + 1);
                }}
              >
                <Workflow size={16} />
                <span>分支画布</span>
              </button>
              <button
                className={
                  "workMenuBtn " + (mode === "ide" ? "activeWork" : "")
                }
                onClick={() => {
                  setIdeMounted(true);
                  M("ide");
                }}
              >
                <Code2 size={16} />
                <span>代码编辑</span>
              </button>
              <h4>
                本地分支 <i />
                {rows.length}
                <button
                  disabled={busy || !repo || !remoteInfo || !rows.length}
                  title={`批量更新全部 ${rows.length} 个本地分支（仅快进）`}
                  onClick={() => previewUpdate(rows)}
                >
                  <CloudDownload size={14} />
                </button>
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
                          (mode === "history" && !historyRemote && i === selected
                            ? "current"
                            : "")
                        }
                      >
                        <button
                          className="branch"
                          onClick={() => void openLocalHistory(i)}
                          onDoubleClick={() => {
                            if (busy) return;
                            if (row.head) {
                              say(`当前已在分支 ${row.name}`);
                            } else {
                              manage({ branch: row, op: "switch" });
                            }
                          }}
                          data-destination={i}
                          title={
                            row.name +
                            (row.head ? "（当前检出分支）" : " · 双击检出分支") +
                            " · 单击查看提交历史，右键打开菜单"
                          }
                        >
                          {row.head ? (
                            <Tag size={14} className="headTagIcon" />
                          ) : (
                            <GitBranch style={{ color: "var(--muted)" }} />
                          )}
                          <span>{row.name}</span>
                          {branchTracks[row.name]?.behind > 0 && (
                            <span
                              className="syncIcon pull"
                              title={`有 ${branchTracks[row.name].behind} 个远程更新待拉取`}
                              onClick={(e) => {
                                e.stopPropagation();
                                if (row.head) void quickPull();
                                else {
                                  const rb = remoteInfo?.branches.find(
                                    (x) => x.name === row.name,
                                  );
                                  if (rb) setComparison({ local: row, remote: rb });
                                }
                              }}
                            >
                              <ArrowDownLeft size={14} />
                            </span>
                          )}
                          {branchTracks[row.name]?.ahead > 0 && (
                            <span
                              className="syncIcon push"
                              title={`有 ${branchTracks[row.name].ahead} 个本地提交待推送`}
                              onClick={(e) => {
                                e.stopPropagation();
                                void quickRemote("push", undefined, undefined, row.name);
                              }}
                            >
                              <ArrowUpRight size={14} />
                            </span>
                          )}
                        </button>
                        <button
                          className="more"
                          disabled={busy || !remoteInfo}
                          title={`更新 ${row.name}（仅快进）`}
                          onClick={() => previewUpdate([row])}
                        >
                          <CloudDownload size={14} />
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
                      <button title="管理远程仓库" disabled={busy} onClick={()=>setConnectionsOpen(true)}><Settings2 size={14}/></button>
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
                          className={
                            "branchRow remoteRow " +
                            (mode === "history" && historyRemote?.branch.full === rb.full
                              ? "current"
                              : "")
                          }
                          onContextMenu={(e) => openRemoteMenu(e, rb)}
                        >
                          <button
                            className="branch"
                            disabled={busy}
                            onClick={() => void openRemoteHistory(rb)}
                            onDoubleClick={() => {
                              if (!busy) setRemoteEdit({ branch: rb, op: "checkout" });
                            }}
                            title={
                              rb.full +
                              " · 单击查看提交历史，双击检出为本地分支，右键管理"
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
        <article className="canvasPane" hidden={mode !== "canvas"}>
          {repo && rows.length > 0 ? (
            <>
              {mode === "canvas" && filterBar}
              <Board
                key={repo}
                repo={repo}
                visible={mode === "canvas"}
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
                  if (!busy && rows[from] && rows[to] && from !== to && commits.length) {
                    setBatch({source: rows[from], target: rows[to], commits});
                  }
                }}
                rows={rows}
                selected={selected}
                select={(i, index, showDiff) => {
                  pick(i, index);
                  showPanel(showDiff ? "compare" : "commit");
                }}
                order={order}
                reorder={setOrder}
                patches={patches}
                logs={logs}
                active={c?.oid}
                focus={focus}
                base={base}
                setBase={chooseBase}
                compare={compare}
                showHistory={showHistory}
                diff={diff}
                incoming={incoming}
                introduced={introduced}
                alignMode={alignMode}
                filterMatched={filterMatched}
                unpushed={unpushed}
                onIncoming={(local,remote)=>{
                  if(busy)return;
                  if(local.head)void quickPull(remote);
                  else setComparison({local,remote});
                }}
                onBranchContext={openBranchMenu}
                onCommitContext={openCommitMenu}
              />
            </>
          ) : (
            <div className="emptyRepo">
              <Box size={36} />
              <h2>打开 Git 仓库</h2>
              <p>选择已有提交的本地仓库，在画布上对比分支、挑选提交或合并改动。</p>
              <div className="openActions">
              <button className="primary" onClick={choose}>
                <FolderOpen size={15} />
                打开本地仓库
              </button>
              <button onClick={() => setCreateOpen(true)}><Plus/>创建新仓库</button>
              <button onClick={()=>setCloneOpen(true)}><Download/>克隆远程仓库</button>
              <button onClick={chooseScanRoot}><FolderSearch/>扫描本地仓库</button>
              </div>
              {(recent.length > 0 || saved.length > 0) && (
                <div className="emptyRecent">
                  <h4>{recent.length ? "最近项目" : "已添加仓库"}</h4>
                  {(recent.length ? recent : saved).slice(0, 5).map((p) => {
                    const label = p.split(/[\\/]/).pop() || p;
                    return (
                      <button key={p} onClick={() => load(p)}>
                        <ProjectAvatar name={label} />
                        <span title={p}>{label}</span>
                        <small>{p}</small>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
        </article>
        {mode === "history" && (
          <article className="history">
            {filterBar}
            <HistoryView
              key={repo}
              actions={{
                openIde: (branch, file) => {
                  setIdeRequest({ repo, branch, file });
                  setIdeMounted(true);
                  M("ide");
                },
                saved: () => void reloadWork(),
                switched: (branch, start) => {
                  if (activeRepo.current !== repo) return;
                  list((prev) => {
                    const next = prev.map((r) => ({ ...r, head: r.name === branch }));
                    if (start) next.push({ ...start, name: branch, head: true });
                    return next;
                  });
                  void reloadWork();
                },
                refresh: async (branch, msg, push) => {
                  await load(repo, branch, false, msg);
                  await reloadWork();
                  if (push) await quickRemote("push", undefined, undefined, branch);
                },
              }}
              repo={repo}
              branchLabel={historyRemote ? historyRemote.branch.full : (b?.name ?? "")}
              loading={historyRemote ? historyRemote.loading : false}
              log={historyRemote ? historyRemote.commits : log}
              activeOid={
                historyRemote
                  ? historyRemote.commits[idx]?.oid
                  : c?.oid
              }
              rows={rows}
              remoteBranches={remoteInfo?.branches ?? []}
              filterMatched={filterMatched}
              onSelect={(index) => {
                setOutsideLog(undefined);
                I(index);
              }}
              onCopyOid={() => say("已复制提交 ID")}
            />
          </article>
        )}
        {mode === "work" && (
          <WorkView key={repo}
            refreshing={workLoading}
            updatedAt={workTime}
            repo={repo}
            snapshot={workSnap}
            readError={workError}
            reloadStatus={() => reloadWork()}
            refreshRepo={(target, message) => load(repo, target, false, message)}
            pushAfterCommit={async () => quickRemote("push")}
          />
        )}
        {repo && ideMounted && (
          <div
            className="ideHostWrap"
            style={{ display: mode === "ide" ? "flex" : "none" }}
          >
            <IdeView
              key={JSON.stringify([repo,current?.name])}
              branch={current?.name??""}
              request={ideRequest?.repo===repo && ideRequest.branch===current?.name ? ideRequest:undefined}
              repo={repo}
              workSnap={workSnap}
              onSaved={() => void reloadWork()}
              notify={say}
            />
          </div>
        )}
        {repo && right && mode === "canvas" && (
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
              <button title="关闭" onClick={() => toggleRight(false)}>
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
                  <div className="panelTabs netTabs">
                    <button className={!showHistory ? "chosen" : ""} onClick={() => setShowHistory(false)}>
                      <FileDiff size={14} />实际差异
                    </button>
                    <button className={showHistory ? "chosen" : ""} onClick={() => setShowHistory(true)}>
                      <GitCommitHorizontal size={14} />提交历史
                    </button>
                  </div>
                  {!showHistory ? (
                    <p className="compareSub">
                      {b.name === base ? "选择分支查看与基准的文件差异" : <>基准 {base} → {b.name}</>}
                    </p>
                  ) : b.name !== base ? (
                    <p className="compareSub">
                      提交历史 · 相对 <code>{base}</code>
                      {diff ? (
                        diff.ahead === 0 && diff.behind === 0 ? (
                          <span className="badge synced">HEAD 相同</span>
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
                        diffError ? "比较未完成" : "计算中…"
                      )}
                    </p>
                  ) : (
                    <p className="compareSub">
                      当前为基准分支，以下展示其他分支相对 <code>{base}</code> 的独有提交数量（含等价补丁）：
                    </p>
                  )}
                  {showHistory && diff && b.name !== base && <div className="historyFacts">
                    <div>两端净差异 · {diff.files ? `${diff.files} 个文件` : "两个分支内容相同"}</div>
                    <div>补丁对比 · {diff.equivalent === null ? "计算失败" :
                      `领先中 ${diff.extra.filter(c=>diff.equivalent?.includes(c.oid)).length} 条、落后中 ${diff.missing.filter(c=>diff.equivalent?.includes(c.oid)).length} 条等价`}</div>
                    <small>按提交 ID 统计全部历史，补丁等价仍计入。补丁仅对比下列提交，每侧最多 40 条。</small>
                  </div>}
                  {b.name !== base && (
                    <div className="compareQuick">
                      <button
                        disabled={busy}
                        onClick={() => chooseBase(b.name)}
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
                          {mergeLabel(base, b.name)}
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
                          {mergeLabel(b.name, base)}
                        </button>
                      )}
                    </div>
                  )}
                </div>
                {(b.name === base ? compareError : diffError) && (
                  <OperationError message="分支比较未完成" detail={b.name === base ? compareError : diffError}
                    retry={() => void load(repo, b.name)} />
                )}
                {b.name === base ? (
                  <div className="overviewList">
                    {rows
                      .map((r, i) => ({
                        row: r,
                        index: i,
                        st: compare[r.name],
                      }))
                      .filter((x) => x.row.name !== base)
                      .sort(
                        (a, b2) =>
                          (b2.st?.ahead ?? -1) - (a.st?.ahead ?? -1) ||
                          (b2.st?.behind ?? -1) - (a.st?.behind ?? -1),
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
                          {!st ? <small>待比较</small> : !showHistory ? (
                            <small>{!st.stats ? "对比失败" : st.stats[0] ? `${st.stats[0]} 个文件差异` : "内容相同"}</small>
                          ) : st.ahead === 0 && st.behind === 0 ? (
                            <small className="badge synced">同一提交</small>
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
                ) : !showHistory ? (
                  compareBase && <BranchFiles key={JSON.stringify([repo,compareBase.oid,b.oid,b.name])}
                    repo={repo} from={compareBase} to={b} />
                ) : diff && (
                  <div className="diffLists">
                    <div className="diffGroup">
                      <h4>
                        <i className="dot ahead" />
                        领先 {diff.ahead} 个提交
                        <span>（{b.name} 独有）</span>
                      </h4>
                      {diff?.extra.length ? (
                        diff.extra.map((item) => {
                          const baseBranch = rows.find((r) => r.name === base);
                          return (
                            <div className="diffItem" key={item.oid}>
                              <button
                                className="diffCommit"
                                onClick={() => showComparedCommit(selected, item)}
                              >
                                <span>{diff.equivalent?.includes(item.oid) ? <small className="badge base">补丁等价</small> : diff.applied?.includes(item.oid) ? <small className="badge applied">已含改动</small> : null} {item.title}</span>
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
                        落后 {diff.behind} 个提交
                        <span>（来自 {base}）</span>
                      </h4>
                      {diff?.missing.length ? (
                        diff.missing.map((item) => {
                          const baseBranch = rows.find((r) => r.name === base);
                          return (
                            <div className="diffItem" key={item.oid}>
                              <button
                                className="diffCommit"
                                onClick={() => showComparedCommit(rows.findIndex(r => r.name === base), item)}
                              >
                                <span>{diff.equivalent?.includes(item.oid) ? <small className="badge base">补丁等价</small> : diff.applied?.includes(item.oid) ? <small className="badge applied">已含改动</small> : null} {item.title}</span>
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
                        target: pickTarget(b),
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
                    撤销提交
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
            {rightTab === "commit" && c && (
              <CommitFilesTree repo={repo} commit={c} />
            )}
          </aside>
          </>
        )}
      </section>
      <div className="status">
        {repo && <>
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
        {workError ? (
          <>
            <em />
            <button className="retryStatus" title={workError} onClick={() => void reloadWork()}>
              工作区读取失败 · 重试
            </button>
          </>
        ) : workCount > 0 ? (
          <>
            <em />
            未提交更改 {workCount}
          </>
        ) : null}
        </>}
        <i />
        {repo && workSnap && !workError && <u />}
        {repo ? "本地仓库" : "未打开仓库"}
        <em />
        GitCanvas
      </div>
      {confirmAbort && inProgress && (
        <Modal
          title={
            inProgress === "rebase"
              ? "确认终止变基？"
              : inProgress === "cherry-pick"
                ? "确认终止挑选提交？"
                : inProgress === "revert"
                  ? "确认终止撤销提交？"
                  : "确认终止合并？"
          }
          busy={busy}
          close={() => setConfirmAbort(false)}
        >
          <p>
            当前仓库正处于未完成的 <code>{inProgress}</code> 状态。终止后将放弃本次未完成的合并/冲突改动，并把工作区恢复到操作前的状态。
          </p>
          <div className="mergeActions">
            <button disabled={busy} onClick={() => setConfirmAbort(false)}>
              取消
            </button>
            <button
              className="danger"
              disabled={busy}
              onClick={() => void runAbortOperation()}
            >
              确认终止
            </button>
          </div>
        </Modal>
      )}
      {batch && <BatchPreview repo={repo} batch={batch} busy={busy} close={()=>setBatch(null)} apply={runBatchPick}/>}
      {batchError && (
        <Modal title="批量挑选中断" busy={false} close={() => setBatchError("")}>
          <pre role="alert">{batchError}</pre>
          <div className="mergeActions">
            <button onClick={() => setBatchError("")}>关闭</button>
            {retryBatch && (
              <button className="primary" onClick={() => {
                setBatchError("");
                setBatch(retryBatch);
              }}>
                查看未完成的 {retryBatch.commits.length} 条
              </button>
            )}
          </div>
        </Modal>
      )}
      {remoteError && (() => {
        const isDirty =
          (remoteError.op === "pull" || remoteError.op === "push") &&
          /未提交|工作区|更改|uncommitted|local changes|clean|stash/i.test(
            remoteError.detail,
          );
        const opLabel = remoteError.op === "pull" ? "拉取" : "推送";
        return (
          <Modal
            title={{ push: "推送未完成", fetch: "获取未完成", pull: "拉取未完成" }[remoteError.op]}
            busy={busy}
            close={() => setRemoteError(undefined)}
          >
            <p role="alert">
              {remoteError.op === "pull"
                ? "拉取远程代码失败，请检查工作区状态、网络或权限。"
                : "请检查远程地址、权限和网络。推送结果不确定时，请先获取远程更新。"}
            </p>
            <details open={remoteError.op === "pull"}>
              <summary>Git 详情</summary>
              <pre>{remoteError.detail}</pre>
            </details>
            {isDirty && (
              <p className="stashReminder">
                提示：点击「储藏并{opLabel}」将自动储藏当前未提交的修改并继续{opLabel}。完成后请自行前往「工作区 → 恢复」恢复文件。
              </p>
            )}
            <div className="mergeActions">
              <button onClick={() => setRemoteError(undefined)}>关闭</button>
              {isDirty ? (
                <button
                  className="primary"
                  disabled={busy}
                  onClick={async () => {
                    const err = remoteError;
                    setRemoteError(undefined);
                    try {
                      await invoke("quick_stash", {
                        path: repo,
                        message: `${opLabel}前自动储藏`,
                      });
                      await reloadWork();
                      if (err.op === "pull") void quickPull(undefined, true);
                      else {
                        say("已自动储藏工作区修改，推送完成后请到「工作区 → 恢复」自行恢复文件");
                        void quickRemote("push");
                      }
                    } catch (e) {
                      setRemoteError({ op: err.op, detail: String(e), remote: err.remote });
                    }
                  }}
                >
                  储藏并{opLabel}
                </button>
              ) : (
                <button
                  disabled={busy}
                  onClick={() => {
                    const err = remoteError;
                    setRemoteError(undefined);
                    if (err.op === "pull") void quickPull();
                    else void quickRemote(err.op, undefined, err.remote);
                  }}
                >
                  {remoteError.op === "push" ? "重新预览" : "重试"}
                </button>
              )}
            </div>
          </Modal>
        );
      })()}
      {batchUpdate && batchUpdate.repo === repo && (
        <Modal
          title={
            batchUpdate.results
              ? "分支更新结果"
              : batchUpdate.targets.length === 1
                ? `更新本地分支 ${batchUpdate.targets[0].name}`
                : `批量更新 ${batchUpdate.targets.length} 个本地分支`
          }
          busy={busy} close={() => setBatchUpdate(undefined)}>
          {!batchUpdate.results && (
            <p>从各自的远程上游获取最新提交，仅快进更新。分叉的分支会跳过。</p>
          )}
          <div className="branchUpdateList">
            {batchUpdate.targets.map((target, index) => (
              <div key={target.name}>
                <strong>{target.name}{target.head && "（当前）"}</strong>
                <span>{target.upstream ? "← " + target.upstream : "未设置上游，将跳过"}</span>
                {batchUpdate.results && <small>{batchUpdate.results[index]}</small>}
              </div>
            ))}
          </div>
          {batchUpdate.error && <p role="alert">{batchUpdate.error}</p>}
          {busy && <p role="status">{busyText}</p>}
          <div className="mergeActions">
            <button disabled={busy} onClick={() => setBatchUpdate(undefined)}>
              {batchUpdate.results || batchUpdate.error ? "关闭" : "取消"}
            </button>
            {!batchUpdate.results && !batchUpdate.error && (
              <button className="primary" disabled={busy || !batchUpdate.targets.some(t => t.upstream)}
                onClick={updateChecked}>确认更新</button>
            )}
          </div>
        </Modal>
      )}
      {pushChoices.length > 0 && (
        <Modal title="确认推送目标" busy={busy} close={() => setPushChoices([])}>
          <p>本地分支 {pushChoices[0].branch} · {pushChoices[0].head.slice(0,8)}</p>
          <p>提交数按本地远程跟踪记录估算。请先获取对应远程的更新。</p>
          {pushChoices.map(target => (
            <button key={target.remote} disabled={busy} onClick={() => {
              setPushChoices([]);
              setPushPreview(target);
            }}>
              预览 {target.remote}/{target.destination} · {target.ahead == null ? "提交数未知" : target.ahead + " 个提交"}{target.track ? " 并设置上游" : ""}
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
          refresh={(success) => load(repo, pair.target.name, success, success ? `已在本地${mergeLabel(pair.source.name, pair.target.name)} · 未推送` : undefined)}
          resolveConflict={(req) => setConflictReq(req)}
        />
      )}
      {scanRoot && (
        <ScanDialog root={scanRoot} saved={saved} close={() => setScanRoot("")}
          load={p => { setScanRoot(""); void load(p); }}
          save={paths => {
            saveRepositories([...new Set([...saved, ...paths])]);
            setScanRoot("");
            say(`已添加 ${paths.length} 个仓库，点击左上角仓库名称查看`);
          }}
        />
      )}
      {createOpen && (
        <CreateDialog close={() => setCreateOpen(false)} opened={p => {
          setCreateOpen(false);
          void load(p, undefined, false, "已创建并打开仓库");
        }} />
      )}
      {cloneOpen && <CloneDialog close={()=>setCloneOpen(false)} opened={p=>{
        setCloneOpen(false);
        void load(p,undefined,false,"已克隆并打开仓库");
      }}/>}
      {connectionsOpen && repo && <ConnectionDialog repo={repo} close={()=>setConnectionsOpen(false)}
        refresh={async()=>{await Promise.all([reloadRemote(repo),reloadUndo(repo)])}}
        fetchRemote={name=>quickRemote("fetch",undefined,name)}/>}
      {comparison && repo && <RemoteCompare repo={repo} local={comparison.local} remote={comparison.remote}
        close={()=>setComparison(undefined)} pull={()=>{
          const target = comparison.remote;
          setComparison(undefined);
          void quickPull(target);
        }}/>}
      {pullOpen && repo && (
        <PullDialog key={repo} repo={repo} initial={pullOpen.initial} preloaded={pullOpen.preloaded}
          close={() => {
            setPullOpen(undefined);
            void reloadRemote(repo);
            void reloadUndo(repo);
          }}
          refresh={() => load(repo, rows.find(r => r.head)?.name)}
          done={(target, message, focusTip, ids) => {
            setPullOpen(undefined);
            void load(repo, target, false, message, (fresh) => {
              const head=fresh.find(row=>row.head && row.name===target);
              if (head && ids.length) setIntroduced(new Set([...ids,head.oid]));
              if (focusTip) {
                M("canvas");
                locate(n => n + 1);
              }
            });
          }}
        />
      )}
      {pushPreview && repo && (
        <PushDialog
          repo={repo}
          target={pushPreview}
          close={() => setPushPreview(undefined)}
          confirm={() => {
            setPushPreview(undefined);
            void quickRemote("push", pushPreview);
          }}
        />
      )}
      {conflictReq && (
        <ConflictMerge
          request={conflictReq}
          refresh={() => load(repo, conflictReq.target)}
          close={() => setConflictReq(null)}
          done={(msg) => void load(repo, conflictReq.target, false, msg)}
        />
      )}
      {settingsOpen && (
        <SettingsDialog
          updates={updates}
          showUpdates={showUpdates}
          settings={settings}
          update={setSettings}
          close={() => { setSettingsOpen(false); setShowUpdates(false); }}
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
      {notice && !busy && <div className="noticeToast" role="status">{notice}</div>}
    </main>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
