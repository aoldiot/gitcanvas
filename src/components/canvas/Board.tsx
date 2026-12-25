import { minimapAxis } from "../../lib/minimap";
import { useCommitHistory } from "../../hooks/useCommitHistory";
import type { Incoming } from "../git/RemoteCompare";
import type { RemoteBranch } from "../git/Remote";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, useMemo } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Application, Graphics } from "pixi.js";
import {
  GitBranch,
  GitMerge,
  Hand,
  Maximize,
  Minus,
  MousePointer2,
  Plus,
  LayoutGrid,
  Flag,
  ArrowUpDown,
  Cherry,
  X,
} from "lucide-react";
import {
  colors,
  type Branch,
  type BranchDiff,
  type BranchStatus,
  type Commit,
} from "../../lib/data";
type Pt = { x: number; y: number };
type View = Pt & { z: number };

import { layout, pitch, headerOffset, selectedCommits, fitView, type AlignMode } from "../../lib/tree";
export default function Board({
  repo,
  visible,
  rows,
  selected,
  select,
  focus,
  order,
  reorder,
  merge,
  transfer,
  batchPick,
  patches,
  logs,
  active,
  base,
  setBase,
  compare,
  showHistory,
  diff,
  incoming, introduced, onIncoming,
  alignMode,
  filterMatched,
  unpushed,
  onBranchContext,
  onCommitContext,
}: {
  repo: string;
  visible: boolean;
  rows: Branch[];
  selected: number;
  select: (i: number, index: number, showDiff?: boolean) => void;
  focus: number;
  order: number[];
  transfer: (
    from: number,
    c: Commit,
    to: number,
    action: "pick" | "revert" | "restore",
  ) => void;
  patches: Record<string, string>;
  batchPick?: (from: number, commits: Commit[], to: number) => void;
  merge: (from: number, to: number) => void;
  reorder: (order: number[]) => void;
  logs: Record<number, Commit[]>;
  active?: string;
  base: string;
  setBase: (name: string) => void;
  compare: Record<string, BranchStatus>;
  showHistory: boolean;
  diff: BranchDiff | null;
  incoming: Map<number,Incoming>;
  introduced: Set<string>;
  alignMode: AlignMode;
  filterMatched?: Set<string> | null;
  unpushed?: Set<string>;
  onIncoming: (local:Branch,remote:RemoteBranch)=>void;
  onBranchContext?: (e: React.MouseEvent, branchIndex: number) => void;
  onCommitContext?: (e: React.MouseEvent, branchIndex: number, commit: Commit) => void;
}) {
  const [linking, link] = useState<{
    item?: Commit;
    restorePoint?: Commit;
    from: number;
    to: number;
    x: number;
    y: number;
    sx: number;
    sy: number;
  } | null>(null);
  function ancestorAt(x: number, y: number, from: number) {
    const oid = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-oid]")?.dataset.oid;
    return oid && oid !== rows[from].oid
      ? logs[from]?.find((item) => item.oid === oid)
      : undefined;
  }
  function columnAt(x: number, y: number, from: number, item?: Commit) {
    const e = el.current;
    if (!e) return -1;
    const rect = e.getBoundingClientRect();
    if (
      x < rect.left ||
      x > rect.right ||
      y < rect.top ||
      y > rect.bottom
    )
      return -1;
    const worldX = (x - rect.left - v.x) / v.z;
    const col = Math.floor((worldX + 14) / pitch);
    if (col < 0 || col >= order.length) return -1;
    const idx = order[col];
    return idx !== from ? idx : -1;
  }
  function target(x: number, y: number, from: number, item?: Commit) {
    const node = document
      .elementFromPoint(x, y)
      ?.closest<HTMLElement>("[data-index],[data-destination],[data-undo]");
    if (node) {
      if (node.dataset.undo) return item ? Number(node.dataset.undo) : -1;
      const index = Number(node.dataset.index ?? node.dataset.destination);
      return item || index !== from ? index : -1;
    }
    return columnAt(x, y, from, item);
  }
  const moving =
    linking && Math.hypot(linking.x - linking.sx, linking.y - linking.sy) > 5;
  const baseIndex = rows.findIndex((r) => r.name === base);
  const visibleLogs = useMemo(() => {
    if (!filterMatched) return logs;
    const filtered: Record<number, Commit[]> = {};
    for (const lane of order) {
      filtered[lane] = (logs[lane] ?? []).filter((c) => filterMatched.has(c.oid));
    }
    return filtered;
  }, [logs, order, filterMatched]);
  const tree = useMemo(
    () =>
      layout(order, visibleLogs, {
        baseIndex,
        compare,
        names: rows.map((r) => r.name),
        alignMode,
        patches,
      }),
    [order, visibleLogs, baseIndex, compare, rows, alignMode, patches],
  );
  const patchMatches = useMemo(()=>{
    const ids=new Set<string>();
    for(const {a,b} of tree.alignedPairs) {
      if(a.commit.oid!==b.commit.oid){
        ids.add(a.commit.oid);ids.add(b.commit.oid);
      }
    }
    return ids;
  },[tree]);
  const baseTip = baseIndex >= 0 ? tree.tipNode.get(baseIndex) : undefined;
  const extraOids = useMemo(
    () => new Set(diff?.extra.map((c) => c.oid) ?? []),
    [diff],
  );
  const missingOids = useMemo(
    () => new Set(diff?.missing.map((c) => c.oid) ?? []),
    [diff],
  );
  const checkedAppliedRef = useRef<Set<string>>(new Set());
  const inFlightAppliedRef = useRef<Set<string>>(new Set());
  const repoRef = useRef(repo);
  repoRef.current = repo;
  const [appliedPairs, setAppliedPairs] = useState<Set<string>>(() => new Set());
  const [appliedTick, setAppliedTick] = useState(0);
  useEffect(() => {
    checkedAppliedRef.current = new Set();
    inFlightAppliedRef.current = new Set();
    setAppliedPairs(new Set());
  }, [repo]);

  const ghostCandidates = useMemo(() => {
    if (order.length < 2) return [];
    const laneOidSets = new Map<number, Set<string>>();
    const lanePatchSets = new Map<number, Set<string>>();
    for (const lane of order) {
      const oids = new Set<string>();
      const ps = new Set<string>();
      for (const c of logs[lane] ?? []) {
        oids.add(c.oid);
        if (patches[c.oid]) ps.add(patches[c.oid]);
      }
      laneOidSets.set(lane, oids);
      lanePatchSets.set(lane, ps);
    }

    const byY = new Map<number, { lanes: Set<number>; rep: { lane: number; commit: Commit } }>();
    for (const n of tree.nodes.values()) {
      if (!order.includes(n.lane)) continue;
      let entry = byY.get(n.y);
      if (!entry) {
        entry = { lanes: new Set([n.lane]), rep: { lane: n.lane, commit: n.commit } };
        byY.set(n.y, entry);
      } else {
        entry.lanes.add(n.lane);
        if (n.lane === baseIndex) entry.rep = { lane: n.lane, commit: n.commit };
      }
    }

    const sortedYs = [...byY.keys()].sort((a, b) => a - b);
    const list: Array<{
      key: string;
      lane: number;
      col: number;
      y: number;
      srcLane: number;
      commit: Commit;
      targetTip: string;
    }> = [];
    for (const y of sortedYs) {
      const row = byY.get(y)!;
      const c = row.rep.commit;
      const cPatch = patches[c.oid];
      for (let col = 0; col < order.length; col++) {
        const lane = order[col];
        if (row.lanes.has(lane)) continue;
        const targetTip = rows[lane]?.oid;
        if (!targetTip) continue;
        // Skip if this commit (or its exact patch) already exists elsewhere in the lane.
        if (laneOidSets.get(lane)?.has(c.oid)) continue;
        if (cPatch && lanePatchSets.get(lane)?.has(cPatch)) continue;
        list.push({
          key: `${c.oid}:${targetTip}`,
          lane,
          col,
          y,
          srcLane: row.rep.lane,
          commit: c,
          targetTip,
        });
      }
    }
    return list;
  }, [order, tree, logs, patches, rows, baseIndex]);

  useEffect(() => {
    if (!repo || !visible || ghostCandidates.length === 0) return;
    const toCheck: Array<{ oid: string; parent: string | null; target: string }> = [];
    const queued = new Set<string>();
    for (const g of ghostCandidates) {
      if (
        checkedAppliedRef.current.has(g.key) ||
        inFlightAppliedRef.current.has(g.key) ||
        queued.has(g.key)
      )
        continue;
      queued.add(g.key);
      const firstParent = g.commit.parents.split(" ").filter(Boolean)[0] ?? null;
      toCheck.push({ oid: g.commit.oid, parent: firstParent, target: g.targetTip });
      if (toCheck.length >= 120) break;
    }
    if (toCheck.length === 0) return;
    const keys = toCheck.map((item) => `${item.oid}:${item.target}`);
    for (const k of keys) inFlightAppliedRef.current.add(k);
    const reqRepo = repo;
    invoke<[string, string][]>("check_commits_applied", { path: reqRepo, items: toCheck })
      .then((hits) => {
        if (repoRef.current !== reqRepo) return;
        for (const k of keys) {
          inFlightAppliedRef.current.delete(k);
          checkedAppliedRef.current.add(k);
        }
        if (hits.length) {
          setAppliedPairs((prev) => {
            let changed = false;
            const next = new Set(prev);
            for (const [oid, target] of hits) {
              const k = `${oid}:${target}`;
              if (!next.has(k)) {
                next.add(k);
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
        if (toCheck.length >= 120) {
          setAppliedTick((t) => t + 1);
        }
      })
      .catch(() => {
        if (repoRef.current !== reqRepo) return;
        for (const k of keys) inFlightAppliedRef.current.delete(k);
      });
  }, [repo, visible, ghostCandidates, appliedTick]);

  const history = useCommitHistory(repo, visible, ghostCandidates, logs);
  const ghostNodes = useMemo(() => ghostCandidates.flatMap(g => {
    const hit = history.get(g.key);
    const current = appliedPairs.has(g.key) || hit?.current;
    if (!current && !hit) return [];
    const commits = current && !hit?.full ? [] : hit?.commits ?? [];
    const label = current ? "已含改动" : hit?.full ? "历史已含" : "部分包含";
    const target = commits[0];
    const detail = commits.map(id => id.slice(0, 7)).reverse().join(" + ");
    const hint = target ? detail + "（点击定位" + (commits.length > 1 ? "最后一次贡献" : "目标提交") + "）" : "点击查看原提交";
    return [{ ...g, label, target, hint, count: commits.length }];
  }), [ghostCandidates, appliedPairs, history]);
  function locateRelation(g: (typeof ghostNodes)[number]) {
    const lane = g.target ? g.lane : g.srcLane;
    const oid = g.target ?? g.commit.oid;
    const idx = logs[lane]?.findIndex(c => c.oid === oid) ?? -1;
    if (idx < 0) return;
    select(lane, idx, false);
    const node = [...tree.nodes.values()].find(n => n.lane === lane && n.commit.oid === oid);
    const e = el.current;
    if (node && e) view({
      x: e.clientWidth / 2 - (order.indexOf(lane) + 0.5) * pitch * v.z,
      y: e.clientHeight * 0.4 - node.y * v.z, z: v.z,
    });
  }
  const effectiveHeaders = useMemo(() => {
    const map = new Map(tree.headers);
    for (const g of ghostNodes) {
      const cur = map.get(g.lane);
      const needed = g.y - headerOffset;
      if (cur === undefined || needed < cur) {
        map.set(g.lane, needed);
      }
    }
    return map;
  }, [tree.headers, ghostNodes]);
  const baseOids = useMemo(
    () => new Set((baseIndex >= 0 ? logs[baseIndex] : undefined)?.map((c) => c.oid) ?? []),
    [baseIndex, logs],
  );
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
    reorder(sorted);
    fit(false);
  }
  const [dragX, move] = useState<{ lane: number; x: number } | null>(null);
  const el = useRef<HTMLDivElement>(null),
    lines = useRef<HTMLDivElement>(null);
  const [ink, setInk] = useState<Graphics>();
  const [hand, setHand] = useState(false);
  const [spaceHeld, setSpaceHeld] = useState(false);
  const panMode = hand || spaceHeld;

  const [v, view] = useState<View>({ x: 0, y: 0, z: 1 });
  const [boardSize, setBoardSize] = useState({ w: 960, h: 640 });
  const [miniOpen, setMiniOpen] = useState(true);
  const miniDrag = useRef(false);
  // Preview the gesture with a transform, then lay out enlarged text and SVGs
  // at their final size. Keep a full-size layout for very small fit views.
  const [layoutZoom, setLayoutZoom] = useState(1);
  useEffect(() => {
    const next = Math.max(1, v.z);
    if (next === layoutZoom || !CSS.supports("zoom", "2")) return;
    const timer = window.setTimeout(() => setLayoutZoom(next), 120);
    return () => window.clearTimeout(timer);
  }, [v.z, layoutZoom]);
  const [pickedIds, setPickedIds] = useState<Set<string>>(() => new Set());
  const lastPickedRef = useRef<{ lane: number; oid: string } | null>(null);
  const [batchTarget, setBatchTarget] = useState<string>("");
  const [marquee, setMarquee] = useState<{
    sx: number;
    sy: number;
    x: number;
    y: number;
  } | null>(null);
  const anchorRef = useRef<{ oid: string; y: number } | null>(null);
  const drag = useRef<{ i: number; origin: Pt; x: number; y: number; clearOnClick?: boolean } | null>(
    null,
  );
  const help = useRef<HTMLDetailsElement>(null);
  function clearSelection() {
    setPickedIds(new Set());
    lastPickedRef.current = null;
  }
  useEffect(() => {
    if (!visible) {
      setSpaceHeld(false);
      if (help.current) help.current.open = false;
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.altKey || e.ctrlKey) return;
      const target = e.target;
      if (!(target instanceof HTMLElement) || document.querySelector("dialog[open], .ctxMenu")) return;
      if (e.key === "Escape" && help.current?.open) {
        help.current.open = false;
        return;
      }
      if (target !== document.body && !el.current?.contains(target)) return;
      if (target.isContentEditable || target.closest("input, textarea, select")) return;
      if (e.key === "Escape") { clearSelection(); setHand(false); }
      if (target.closest("summary, a, button, [role=button]")) return;
      if (e.code === "Space") {
        e.preventDefault();
        setSpaceHeld(true);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpaceHeld(false);
    };
    const onBlur = () => setSpaceHeld(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [visible]);
  useEffect(() => {
    clearSelection();
  }, [rows, alignMode]);
  const pickedInfo = useMemo(()=>selectedCommits(pickedIds,tree.nodes,logs), [pickedIds,tree.nodes,logs]);
  const [feedback, announce] = useState("");
  useEffect(()=>{
    if(!feedback)return;
    const id=window.setTimeout(()=>announce(""),2600);
    return ()=>window.clearTimeout(id);
  },[feedback]);
  const effectiveBatchTarget =
    batchTarget &&
    rows.some((r) => r.name === batchTarget) &&
    batchTarget !== rows[pickedInfo?.sourceLane ?? -1]?.name
      ? batchTarget
      : (rows.find(
          (r) =>
            r.name === base && r.name !== rows[pickedInfo?.sourceLane ?? -1]?.name,
        )?.name ??
        rows.find((r) => r.name !== rows[pickedInfo?.sourceLane ?? -1]?.name)
          ?.name ??
        "");
  function centerOnBase(keepZoom = false) {
    const e = el.current;
    if (!e?.clientWidth) return;
    const z = keepZoom ? v.z : 1;
    const anchorLane =
      baseIndex >= 0 && order.includes(baseIndex) ? baseIndex : order[0];
    const baseCol = Math.max(0, order.indexOf(anchorLane));
    const baseHeaderY = effectiveHeaders.get(anchorLane) ?? 32;
    const scaledW = tree.width * z;
    const x =
      scaledW <= e.clientWidth - 48
        ? Math.round((e.clientWidth - scaledW) / 2)
        : Math.round(e.clientWidth / 2 - (baseCol * pitch + (pitch - 12) / 2) * z);
    const y = Math.round(28 - baseHeaderY * z);
    view({ x, y, z });
  }
  function fit(all = true) {
    const e = el.current!;
    if (!e?.clientWidth) return;
    if (!all) {
      centerOnBase(false);
      return;
    }
    const next = fitView(e.clientWidth, e.clientHeight - (pickedInfo ? 75 : 0), tree, true);
    view(next);
    announce("已适应全部可见分支 · " + order.length + " 列");
  }
  // Keep the same point in view on resize without resetting manual zoom or pan.
  useLayoutEffect(() => {
    const board = el.current!;
    let width = board.clientWidth;
    let height = board.clientHeight;
    if (width && height) setBoardSize({ w: width, h: height });
    const observer = new ResizeObserver(() => {
      if (!board.clientWidth || !board.clientHeight) return;
      const dx = (board.clientWidth - width) / 2;
      const dy = (board.clientHeight - height) / 2;
      width = board.clientWidth;
      height = board.clientHeight;
      setBoardSize({ w: width, h: height });
      if (dx || dy) view(old => ({
        ...old,
        x: old.x >= 18 ? Math.max(18, old.x + dx) : old.x + dx,
        y: old.y >= 66 ? Math.max(66, old.y + dy) : old.y + dy,
      }));
    });
    observer.observe(board);
    return () => observer.disconnect();
  }, []);
  const fitted = useRef(false);
  useLayoutEffect(() => {
    if (!fitted.current && tree.nodes.size > 0 && el.current?.clientWidth) {
      fitted.current = true;
      fit(false);
      return;
    }
    // Anchor viewport to the previously centered commit so merges never cause a jump.
    const prev = anchorRef.current;
    if (prev && tree.nodes.size > 0) {
      let matchY: number | undefined;
      for (const n of tree.nodes.values()) {
        if (n.commit.oid === prev.oid) {
          matchY = n.y;
          break;
        }
      }
      if (matchY !== undefined && Math.abs(matchY - prev.y) > 1) {
        const dy = matchY - prev.y;
        anchorRef.current = { oid: prev.oid, y: matchY };
        view((o) => ({ ...o, y: o.y - dy * o.z }));
      }
    }
  }, [tree]);
  useEffect(() => {
    const e = el.current;
    if (!e || tree.nodes.size === 0) return;
    const centerWorldY = (e.clientHeight * 0.4 - v.y) / v.z;
    let best: { oid: string; y: number; dist: number } | null = null;
    for (const n of tree.nodes.values()) {
      const dist = Math.abs(n.y - centerWorldY);
      if (!best || dist < best.dist) best = { oid: n.commit.oid, y: n.y, dist };
    }
    if (best) anchorRef.current = { oid: best.oid, y: best.y };
  }, [v.y, v.z, tree]);
  useLayoutEffect(() => {
    if (!focus || !visible) return;
    centerOnBase(false);
  }, [focus, visible]);
  useEffect(() => {
    const app = new Application();
    let dead = false,
      ready = false;
    app
      .init({
        resizeTo: el.current!,
        backgroundAlpha: 0,
        antialias: true,
        autoDensity: true,
        resolution: devicePixelRatio,
      })
      .then(() => {
        if (dead) {
          app.destroy(true);
          return;
        }
        ready = true;
        lines.current!.append(app.canvas);
        setInk(app.stage.addChild(new Graphics()));
      });
    return () => {
      dead = true;
      if (ready) app.destroy(true, { children: true });
    };
  }, []);
  useLayoutEffect(() => {
    if (!ink) return;
    ink.clear();
    ink.position.set(v.x, v.y);
    ink.scale.set(v.z);

    const link = (
      x: number,
      y: number,
      u: number,
      w: number,
      lane: number,
      side = false,
    ) => {
      const color = colors[lane % 5];
      const mid = w - 39;
      if (x === u && side) {
        ink.moveTo(x, y).bezierCurveTo(x - 32, y + 24, u - 32, w - 24, u, w);
      } else if (x === u) ink.moveTo(x, y).lineTo(u, w);
      else {
        const r = 20 * Math.sign(u - x);
        ink
          .moveTo(x, y)
          .lineTo(x, mid - 20)
          .quadraticCurveTo(x, mid, x + r, mid)
          .lineTo(u - r, mid)
          .quadraticCurveTo(u, mid, u, mid + 20)
          .lineTo(u, w);
      }
      ink.stroke({ color, width: 2.4 });
    };
    // Draw subtle horizontal alignment rails between matched commits (including ghost cards) across branches.
    const rowXs = new Map<number, number[]>();
    for (const n of tree.nodes.values()) {
      const list = rowXs.get(n.y) ?? [];
      list.push(n.x);
      rowXs.set(n.y, list);
    }
    for (const g of ghostNodes) {
      const list = rowXs.get(g.y) ?? [];
      list.push(g.col * pitch + 18);
      rowXs.set(g.y, list);
    }
    for (const [ry, xs] of rowXs) {
      if (xs.length < 2) continue;
      xs.sort((a, b) => a - b);
      for (let idx = 0; idx < xs.length - 1; idx++) {
        const x1 = xs[idx] + 8;
        const x2 = xs[idx + 1] - 8;
        for (let x = x1; x < x2; x += 8) {
          ink.moveTo(x, ry).lineTo(Math.min(x + 4, x2), ry);
        }
      }
      ink.stroke({ color: 0x8b7aff, alpha: 0.32, width: 1.5 });
    }
    order.forEach((i, k) => {
      const tip = tree.tipNode.get(i);
      const hy = effectiveHeaders.get(i) ?? 30;
      if (tip) link(k * pitch + 18, hy + 56, tip.x, tip.y, i);
    });
    for (const n of tree.nodes.values()) {
      tree
        .parents(n)
        .forEach((p, j) =>
          link(n.x, n.y, p.x, p.y, j ? p.lane : n.lane, j > 0),
        );
    }
  }, [ink, tree, rows, order, ghostNodes, effectiveHeaders]);
  useLayoutEffect(() => {
    if (ink) {
      ink.position.set(v.x, v.y);
      ink.scale.set(v.z);
    }
  }, [v, ink]);
  function zoom(
    k: number,
    x = el.current!.clientWidth / 2,
    y = el.current!.clientHeight / 2,
  ) {
    view((old) => {
      const z = Math.max(Math.min(0.08, old.z), Math.min(2.5, old.z * k));
      return {
        z,
        x: x - ((x - old.x) * z) / old.z,
        y: y - ((y - old.y) * z) / old.z,
      };
    });
  }
  useEffect(() => {
    const e = el.current!;
    function wheel(ev: WheelEvent) {
      ev.preventDefault();
      const r = e.getBoundingClientRect();
      if (
        ev.ctrlKey ||
        ev.metaKey ||
        ev.deltaMode ||
        (Math.abs(ev.deltaY) >= 80 && !ev.deltaX)
      )
        zoom(
          Math.exp(-ev.deltaY * (ev.ctrlKey ? 0.012 : 0.002)),
          ev.clientX - r.left,
          ev.clientY - r.top,
        );
      else view((o) => ({ ...o, x: o.x - ev.deltaX, y: o.y - ev.deltaY }));
    }
    e.addEventListener("wheel", wheel, { passive: false });
    return () => e.removeEventListener("wheel", wheel);
  }, []);
  return (
    <div
      className={"board " + (panMode ? "hand" : "")}
      ref={el}
      tabIndex={-1}
      onContextMenu={(e) => e.preventDefault()}
      onScroll={(e) => {
        if (e.currentTarget.scrollTop || e.currentTarget.scrollLeft) {
          e.currentTarget.scrollTop = 0;
          e.currentTarget.scrollLeft = 0;
        }
      }}
      style={{
        backgroundSize:
          Math.max(12, v.z * 22) + "px " + Math.max(12, v.z * 22) + "px",
        backgroundPosition: v.x + "px " + v.y + "px",
      }}
      onPointerDown={(e) => {
        if (e.button !== 0 && e.button !== 1 && e.button !== 2) return;
        const node = (e.target as HTMLElement).closest<HTMLElement>(
          "[data-index]",
        );
        const i =
          node && !panMode && e.button === 0 ? Number(node.dataset.index) : -1;
        if (i >= 0 && (e.target as Element).closest(".mergeHandle")) {
          const { clientX: x, clientY: y } = e;
          link({ from: i, to: -1, x, y, sx: x, sy: y });
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
        if (i >= 0) {
          select(i, 0, true);
          drag.current = {
            i,
            origin: { x: order.indexOf(i) * pitch, y: 0 },
            x: e.clientX,
            y: e.clientY,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
        // Right-click drag on blank canvas: draw marquee selection box
        if (e.button === 2 && !(e.target as HTMLElement).closest("[data-index],[data-oid]")) {
          const rect = e.currentTarget.getBoundingClientRect();
          const lx = e.clientX - rect.left;
          const ly = e.clientY - rect.top;
          setMarquee({ sx: lx, sy: ly, x: lx, y: ly });
          clearSelection();
          e.currentTarget.setPointerCapture(e.pointerId);
          return;
        }
        // Left-click / middle-click / Space drag on blank canvas: pan canvas
        if (e.button === 0 || e.button === 1) {
          e.currentTarget.focus({ preventScroll: true });
          drag.current = {
            i: -1,
            clearOnClick: e.button === 0 && !panMode,
            origin: v,
            x: e.clientX,
            y: e.clientY,
          };
          e.currentTarget.setPointerCapture(e.pointerId);
        }
      }}
      onPointerUp={(e) => {
        if (marquee) {
          setMarquee(null);
          e.currentTarget.focus({ preventScroll: true });
          return;
        }
        if (linking) {
          const to = target(e.clientX, e.clientY, linking.from, linking.item);
          const { from, item } = linking;
          if (item) {
            if (Math.hypot(e.clientX - linking.sx, e.clientY - linking.sy) <= 5) {
              e.currentTarget.focus({ preventScroll: true });
              const clickedNode = [...tree.nodes.values()].find(
                (n) => n.lane === from && n.commit.oid === item.oid,
              );
              if (e.shiftKey && clickedNode) {
                const laneList = [...tree.nodes.values()]
                  .filter((n) => n.lane === from && n.x === clickedNode.x)
                  .sort((a, b) => a.y - b.y);
                const anchor = lastPickedRef.current;
                const startIdx =
                  anchor && anchor.lane === from
                    ? laneList.findIndex((n) => n.commit.oid === anchor.oid)
                    : -1;
                const endIdx = laneList.findIndex(
                  (n) => n.id === clickedNode.id,
                );
                if (startIdx >= 0 && endIdx >= 0) {
                  const lo = Math.min(startIdx, endIdx);
                  const hi = Math.max(startIdx, endIdx);
                  setPickedIds(new Set(laneList.slice(lo, hi + 1).map((n) => n.id)));
                } else {
                  setPickedIds(new Set([clickedNode.id]));
                  lastPickedRef.current = { lane: from, oid: item.oid };
                }
              } else if ((e.metaKey || e.ctrlKey) && clickedNode) {
                const next = new Set([...pickedIds].filter(id => tree.nodes.get(id)?.lane === from));
                if (next.has(clickedNode.id)) next.delete(clickedNode.id);
                else next.add(clickedNode.id);
                setPickedIds(next);
                lastPickedRef.current = next.has(clickedNode.id) ? { lane: from, oid: item.oid } : null;
              } else {
                clearSelection();
                lastPickedRef.current = { lane: from, oid: item.oid };
                select(
                  from,
                  logs[from].findIndex((c) => c.oid === item.oid),
                );
              }
            } else if (
              pickedInfo &&
              pickedInfo.commits.length > 1 &&
              pickedInfo.sourceLane === from &&
              pickedInfo.commits.some((c) => c.oid === item.oid) &&
              to >= 0 &&
              to !== from &&
              batchPick
            ) {
              setBatchTarget(rows[to].name);
              batchPick(from, pickedInfo.commits, to);
            } else if (to === -2 || to === -3)
              transfer(from, item, from, to === -2 ? "revert" : "restore");
            else if (to >= 0)
              transfer(from, item, to, to === from ? "revert" : "pick");
          } else if (to >= 0) merge(from, to);
          else {
            const point = ancestorAt(e.clientX, e.clientY, from);
            if (point) transfer(from, point, from, "restore");
          }
          link(null);
          return;
        }
        const d = drag.current;
        if (d?.i === -1) e.currentTarget.focus({ preventScroll: true });
        if (d?.clearOnClick && Math.hypot(e.clientX - d.x, e.clientY - d.y) <= 5) {
          clearSelection();
        }
        if (d && d.i >= 0 && dragX) {
          const a = order.filter((i) => i !== d.i);
          a.splice(Math.max(0, Math.round(dragX.x / pitch)), 0, d.i);
          reorder(a);
        }
      }}
      onLostPointerCapture={() => {
        link(null);
        setMarquee(null);
        drag.current = null;
        move(null);
      }}
      onPointerMove={(e) => {
        if (marquee) {
          const rect = e.currentTarget.getBoundingClientRect();
          const lx = e.clientX - rect.left;
          const ly = e.clientY - rect.top;
          setMarquee({ ...marquee, x: lx, y: ly });
          const x1 = (Math.min(marquee.sx, lx) - v.x) / v.z;
          const x2 = (Math.max(marquee.sx, lx) - v.x) / v.z;
          const y1 = (Math.min(marquee.sy, ly) - v.y) / v.z;
          const y2 = (Math.max(marquee.sy, ly) - v.y) / v.z;
          const hits = new Set<string>();
          for (const n of tree.nodes.values()) {
            const nx1 = n.x - 10,
              nx2 = n.x + 141,
              ny1 = n.y - 24,
              ny2 = n.y + 24;
            if (nx2 >= x1 && nx1 <= x2 && ny2 >= y1 && ny1 <= y2) {
              hits.add(n.id);
            }
          }
          // A box spanning columns selects only the source closest to its start.
          const origin = (marquee.sx - v.x) / v.z;
          const source = [...hits].map(id => tree.nodes.get(id)!)
            .sort((a, b) => Math.abs(a.x + 65 - origin) - Math.abs(b.x + 65 - origin))[0];
          setPickedIds(new Set([...hits].filter(id =>
            tree.nodes.get(id)?.lane === source?.lane && tree.nodes.get(id)?.x === source?.x
          )));
          return;
        }
        if (linking) {
          link({
            ...linking,
            restorePoint: linking.item
              ? undefined
              : ancestorAt(e.clientX, e.clientY, linking.from),
            x: e.clientX,
            y: e.clientY,
            to: target(e.clientX, e.clientY, linking.from, linking.item),
          });
          return;
        }
        const a = drag.current;
        if (!a) return;
        if (a.clearOnClick && Math.hypot(e.clientX - a.x, e.clientY - a.y) > 5) {
          a.clearOnClick = false;
        }
        const k = a.i < 0 ? 1 : v.z,
          p = {
            x: a.origin.x + (e.clientX - a.x) / k,
            y: a.origin.y + (e.clientY - a.y) / k,
          };
        if (a.i < 0) view({ ...p, z: v.z });
        else move({ lane: a.i, x: p.x });
      }}
    >
      <div
        className="world"
        style={{
          // CSS zoom also scales offsets. Keep the origin in Pixi screen coordinates.
          left: v.x / layoutZoom,
          top: v.y / layoutZoom,
          zoom: layoutZoom,
          transform: v.z === layoutZoom ? "none" : `scale(${v.z / layoutZoom})`,
        }}
      >
        {baseTip && (
          <div
            className="waterline"
            style={{ top: baseTip.y, width: Math.max(tree.width + 80, 600) }}
          >
            <span>基准水位 · {base}</span>
          </div>
        )}
        {linking &&
          moving &&
          linking.to >= 0 &&
          order.includes(linking.to) && (
            <div
              className="laneDrop"
              style={
                {
                  left: order.indexOf(linking.to) * pitch - 10,
                  width: pitch - 6,
                  height: Math.max(tree.height + 120, 800),
                  "--c": colors[linking.to % 5],
                } as React.CSSProperties
              }
            />
          )}
        {order.map((i, k) => {
          const isBase = rows[i].name === base;
          const st = compare[rows[i].name];
          const hy = effectiveHeaders.get(i) ?? 30;
          const stickyTop = (14 - v.y) / v.z;
          const effectiveTop = Math.max(hy, stickyTop);
          const isSticky = effectiveTop > hy + 2;
          const pending=incoming.get(i);
          const left=dragX?.lane === i ? dragX.x : k * pitch;
          return (
            <Fragment key={rows[i].name}>
            <button
              data-index={i}
              title={rows[i].name + " · 左键查看差异，右键管理分支，拖动调整顺序"}
              onContextMenu={(e) => {
                if (onBranchContext) {
                  e.preventDefault();
                  e.stopPropagation();
                  onBranchContext(e, i);
                }
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") select(i, 0, true);
              }}
              className={
                "node " +
                (isBase ? "baseNode " : "") +
                (rows[i].head ? "headNode " : "") +
                (isSticky ? "stickyNode " : "") +
                (linking?.to === i ? "dropTarget " : "") +
                (selected === i ? "active" : "")
              }
              style={
                {
                  left,
                  top: effectiveTop,
                  zIndex: dragX?.lane === i ? 5 : isSticky ? 4 : 2,
                  "--c": colors[i % 5],
                } as React.CSSProperties
              }
            >
              <strong>
                <GitBranch size={15} />
                <span>{rows[i].name}</span>
                {rows[i].head && <small className="headPill">当前</small>}
                <div
                  className="mergeHandle"
                  title={
                    "从 " + rows[i].name + " 拖到另一分支合并，或拖到历史提交恢复"
                  }
                >
                  <GitMerge size={15} />
                </div>
              </strong>
              <div className={pending?"nodeMeta withIncoming":"nodeMeta"}>
                {isBase ? (
                  <span className="badge base">
                    <Flag size={10} />
                    基准分支
                  </span>
                ) : !st ? (
                  <span className="badge synced">计算中…</span>
                ) : !showHistory ? (
                  !st.stats ? <span className="badge">对比失败</span> :
                  st.stats[0] === 0 ? (
                    <span className="badge ahead" title={`与 ${base} 文件内容相同`}>内容相同</span>
                  ) : (
                    <span className="badge" title={`相对 ${base} · ${st.stats[0]} 个文件差异 · +${st.stats[1]} −${st.stats[2]}`}>
                      {st.stats[0]} {pending ? "文件" : "个文件差异"}
                      <span className="changeCounts"><b>+{st.stats[1]}</b><b>−{st.stats[2]}</b></span>
                    </span>
                  )
                ) : st.ahead === 0 && st.behind === 0 ? (
                  <span className="badge synced" title={"与 "+base+" 指向同一提交"}>HEAD 相同</span>
                ) : (
                  <>
                    {st.ahead > 0 && (
                      <span className="badge ahead">领先 +{st.ahead}</span>
                    )}
                    {st.behind > 0 && (
                      <span className="badge behind">落后 -{st.behind}</span>
                    )}
                  </>
                )}
              </div>
            </button>
            {pending && <button className="incomingBadge"
              style={{left:left+116,top:effectiveTop+35}}
              onPointerDown={e=>e.stopPropagation()}
              onClick={()=>onIncoming(rows[i],pending.remote)}
              aria-label={`${rows[i].name} 落后 ${pending.remote.full} ${pending.count} 个提交，${rows[i].head?"拉取预览":"比较分支"}`}>
              ↓{pending.count>999?"999+":pending.count}
              <span className="incomingPreview">
                <strong>{pending.remote.full} · 待拉取 {pending.count}</strong>
                {pending.items.map(c=><span key={c.oid}><code>{c.oid.slice(0,7)}</code>{c.title}</span>)}
                <small>{rows[i].head?"点击预览拉取":"点击比较，或用顶部「更新」快进勾选的分支"}</small>
              </span>
            </button>}
            </Fragment>
          );
        })}
        {[...tree.nodes.values()].map(({ id, commit: c, lane, x, y }) => {
          const isAligned = order.includes(baseIndex) && tree.alignedOids.has(c.oid);
          const isPatch = isAligned && patchMatches.has(c.oid);
          const isExtra = lane===selected && selected!==baseIndex && extraOids.has(c.oid);
          const isMissing = lane===baseIndex && selected!==baseIndex && missingOids.has(c.oid);
          const isShared = !isExtra && !isMissing && (isAligned || (lane!==baseIndex && baseOids.has(c.oid)));
          return (
            <button
              key={id}
              data-oid={c.oid}
              onContextMenu={(e) => {
                if (onCommitContext) {
                  e.preventDefault();
                  e.stopPropagation();
                  onCommitContext(e, lane, c);
                }
              }}
              title={
                c.title +
                " · " +
                c.author +
                (isAligned
                  ? isPatch ? " · 等价补丁，提交 ID 不同，仍计入独有历史" : " · 相同提交 ID"
                  : isExtra
                    ? " · 相对 " + base + " 多出的提交"
                    : isMissing
                      ? " · " + rows[selected]?.name + " 缺少此提交"
                      : "") +
                " · 拖到分支挑选，拖到底部回滚"
              }
              className={
                "commit " +
                (introduced.has(c.oid) ? "introduced " : "") +
                (pickedIds.has(id) ? "picked " : "") +
                (isAligned ? "alignedCommit " : "") +
                (isExtra ? "extraCommit " : "") +
                (isMissing ? "missingCommit " : "") +
                (isShared ? "sharedCommit " : "") +
                (linking?.restorePoint?.oid === c.oid ? "rollbackTarget " : "") +
                (active === c.oid ? "active" : "")
              }
              style={
                {
                  left: x - 10,
                  top: y - 32,
                  "--c": colors[lane % 5],
                } as React.CSSProperties
              }
              onPointerDown={(e) => {
                if (panMode || e.button !== 0) return;
                e.stopPropagation();
                const from = lane;
                const { clientX: x, clientY: y } = e;
                link({ item: c, from, to: -1, x, y, sx: x, sy: y });
                el.current!.setPointerCapture(e.pointerId);
              }}
              onClick={(e) => {
                if (panMode || e.metaKey || e.ctrlKey || e.shiftKey) return;
                const i = lane;
                lastPickedRef.current = { lane: i, oid: c.oid };
                select(
                  i,
                  logs[i].findIndex((item) => item.oid === c.oid),
                  false,
                );
              }}
            >
              <b />
              <span>
                <span className="commitTitle">{c.title}</span>
                <code>
                  <span className="authorTag">{c.author}</span>
                  <span className="commitHash">{c.oid.slice(0, 7)}</span>
                  {unpushed?.has(c.oid) && <i className="commitTag unpushed">待推送</i>}
                  {isExtra && !isAligned && <i className="commitTag extra">多出</i>}
                  {isMissing && !isAligned && <i className="commitTag missing">缺少</i>}
                </code>
                <time className="commitTime">
                  {new Date(c.time * 1000).toLocaleString("sv-SE").slice(0, 16)}
                </time>
              </span>
            </button>
          );
        })}
        {ghostNodes.map((g) => (
          <button
            key={`ghost:${g.lane}:${g.commit.oid}:${g.y}`}
            type="button"
            className={"commit ghostCommit " + (active === g.commit.oid ? "active" : "")}
            style={
              {
                left: g.col * pitch + 8,
                top: g.y - 32,
                "--c": colors[g.lane % 5],
              } as React.CSSProperties
            }
            title={
              `${g.commit.title} · ${g.commit.author} · ${rows[g.srcLane]?.name} ${g.commit.oid.slice(0,7)} → ${rows[g.lane]?.name} · ${g.label} · ${g.hint}`
            }
            onPointerDown={(e) => {
              if (panMode || e.button !== 0) return;
              e.stopPropagation();
            }}
            onClick={() => {
              if (panMode) return;
              locateRelation(g);
            }}
          >
            <b />
            <span>
              <span className="commitTitle">{g.commit.title}</span>
              <code>
                <span className="authorTag">{g.commit.author}</span>
                <span className="commitHash">{g.commit.oid.slice(0, 7)}</span>
                <i className={"commitTag " + (g.label === "部分包含" ? "missing" : "applied")}>{g.label}</i>
              </code>
              <time className="commitTime">
                {g.target ? `→ ${g.target.slice(0,7)}${g.count > 1 ? " · 共 " + g.count + " 次提交" : ""}` : new Date(g.commit.time * 1000).toLocaleString("sv-SE").slice(0, 16)}
              </time>
            </span>
          </button>
        ))}
      </div>
      {linking && moving && (
        <>
          <svg className="guide" width="100%" height="100%">
            <path
              fill="none"
              strokeWidth="2.5"
              strokeDasharray="6 4"
              stroke={colors[linking.from % 5]}
              d={
                "M" +
                linking.sx +
                " " +
                linking.sy +
                " Q" +
                (linking.sx + linking.x) / 2 +
                " " +
                (Math.max(linking.sy, linking.y) + 85) +
                " " +
                linking.x +
                " " +
                linking.y
              }
            />
            <circle
              cx={linking.x}
              cy={linking.y}
              r="5"
              fill={colors[linking.from % 5]}
            />
          </svg>
          <div className="mergeHint">
            {linking.item?.oid.slice(0, 7)} {rows[linking.from].name} →{" "}
            {linking.restorePoint
              ? "恢复到 " + linking.restorePoint.oid.slice(0, 8)
              : linking.to === -2
                ? "撤销提交"
                : linking.to === -3
                  ? "恢复整个分支到此版本"
                  : linking.to < 0
                    ? linking.item
                      ? "直接拖到目标分支列即可预览挑选，或拖到底部回滚"
                      : "拖到另一分支列合并，或拖到历史提交恢复"
                    : rows[linking.to].name +
                      (linking.item ? " · 松开预览挑选" : " · 松开预览合并")}
          </div>
        </>
      )}
      {linking?.item && moving && (
        <div className="undoZones">
          <div data-undo="-2" className={linking.to === -2 ? "hot" : ""}>
            撤销提交
          </div>
          <div data-undo="-3" className={linking.to === -3 ? "hot" : ""}>
            恢复整个分支到此版本
          </div>
        </div>
      )}
      <div ref={lines} className="lines" />
      {marquee && (
        <div
          className="marquee"
          style={{
            left: Math.min(marquee.sx, marquee.x),
            top: Math.min(marquee.sy, marquee.y),
            width: Math.abs(marquee.x - marquee.sx),
            height: Math.abs(marquee.y - marquee.sy),
          }}
        />
      )}
      {pickedInfo && pickedInfo.commits.length > 0 && batchPick && (
        <div className="batchBar" onPointerDown={(e) => e.stopPropagation()}>
          <Cherry size={14} />
          <span>
            单列已选 <b>{pickedInfo.commits.length}</b> 个提交（
            {rows[pickedInfo.sourceLane]?.name}）
          </span>
          <select
            aria-label="批量目标分支"
            value={effectiveBatchTarget}
            onChange={(e) => setBatchTarget(e.target.value)}
          >
            {rows
              .filter((r) => r.name !== rows[pickedInfo.sourceLane]?.name)
              .map((r) => (
                <option key={r.name} value={r.name}>
                  挑选到 {r.name}
                </option>
              ))}
          </select>
          <button
            className="primary"
            disabled={!effectiveBatchTarget}
            onClick={() => {
              const targetIdx = rows.findIndex(
                (r) => r.name === effectiveBatchTarget,
              );
              if (targetIdx >= 0) {
                batchPick(pickedInfo.sourceLane, pickedInfo.commits, targetIdx);
              }
            }}
          >
            预览挑选 ({pickedInfo.commits.length})
          </button>
          <button title="清除选区 (Esc)" onClick={clearSelection}>
            <X size={14} />
          </button>
        </div>
      )}
      {(feedback || panMode) && <div className="viewHint" role="status">
        {panMode ? spaceHeld && !hand ? "临时平移 · 松开空格退出" : "平移模式 · Esc 或点击箭头恢复选择" : feedback}
      </div>}
      <div className="minimapWrap" onPointerDown={(e) => e.stopPropagation()}>
        {miniOpen ? (() => {
          const MW = 240;
          const MH = 156;
          const headerVals = [...effectiveHeaders.values()];
          const minX = -20;
          const maxX = Math.max(tree.width + 40, 260);
          const minY = Math.min(0, ...(headerVals.length ? headerVals : [0])) - 20;
          const maxY = Math.max(tree.height + 60, 320);
          const horizontal = minimapAxis(minX, maxX, MW, boardSize.w, v.x, v.z);
          const vertical = minimapAxis(minY, maxY, MH, boardSize.h, v.y, v.z);
          const toX = horizontal.project;
          const toY = vertical.project;
          const panFromEvent = (e: React.PointerEvent<SVGSVGElement>) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const mx = e.clientX - rect.left;
            const my = e.clientY - rect.top;
            const wx = horizontal.unproject(mx);
            const wy = vertical.unproject(my);
            view((o) => ({
              ...o,
              x: Math.round(boardSize.w / 2 - wx * o.z),
              y: Math.round(boardSize.h / 2 - wy * o.z),
            }));
          };
          return (
            <div className="minimap">
              <div className="minimapHead">
                <span>画布预览</span>
                <button
                  type="button"
                  title="收起画布预览"
                  onClick={() => setMiniOpen(false)}
                >
                  <Minus size={12} />
                </button>
              </div>
              <svg
                width={MW}
                height={MH}
                className="minimapSvg"
                onPointerDown={(e) => {
                  e.stopPropagation();
                  miniDrag.current = true;
                  e.currentTarget.setPointerCapture(e.pointerId);
                  panFromEvent(e);
                }}
                onPointerMove={(e) => {
                  if (!miniDrag.current) return;
                  e.stopPropagation();
                  panFromEvent(e);
                }}
                onPointerUp={(e) => {
                  miniDrag.current = false;
                  if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                    e.currentTarget.releasePointerCapture(e.pointerId);
                  }
                }}
                onLostPointerCapture={() => {
                  miniDrag.current = false;
                }}
              >
                {order.map((lane, col) => {
                  const hy = effectiveHeaders.get(lane) ?? 30;
                  const colNodes = [...tree.nodes.values()].filter((n) => n.lane === lane);
                  const lastY = colNodes.length
                    ? Math.max(...colNodes.map((n) => n.y))
                    : hy + 60;
                  const x = toX(col * pitch + 18);
                  return (
                    <g key={lane}>
                      <line
                        x1={x}
                        y1={toY(hy + 20)}
                        x2={x}
                        y2={toY(lastY)}
                        stroke={colors[lane % 5]}
                        strokeOpacity={0.55}
                        strokeWidth={1.6}
                      />
                      <rect
                        x={toX(col * pitch)}
                        y={toY(hy)}
                        width={Math.max(8, 174 * horizontal.scale)}
                        height={Math.max(3, 44 * vertical.scale)}
                        rx={1.5}
                        fill={colors[lane % 5]}
                        fillOpacity={0.85}
                      />
                    </g>
                  );
                })}
                {[...tree.nodes.values()].map((n) => (
                  <circle
                    key={n.id}
                    cx={toX(n.x)}
                    cy={toY(n.y)}
                    r={pickedIds.has(n.id) || active === n.commit.oid ? 2.6 : 1.7}
                    fill={colors[n.lane % 5]}
                  />
                ))}
                <rect
                  className="minimapViewport"
                  x={horizontal.start}
                  y={vertical.start}
                  width={horizontal.length}
                  height={vertical.length}
                  rx={Math.min(3, horizontal.length / 4, vertical.length / 4)}
                />
              </svg>
            </div>
          );
        })() : (
          <button
            type="button"
            className="minimapToggleBtn"
            title="展开画布预览"
            onClick={() => setMiniOpen(true)}
          >
            画布预览
          </button>
        )}
      </div>
      <div className="tools" onPointerDown={(e) => e.stopPropagation()}>
        <button
          title="选择模式 · 单击查看，⌘ / Ctrl 单击多选"
          aria-pressed={!panMode} className={!panMode ? "on" : ""}
          onClick={() => {setHand(false);announce("选择模式 · 单击查看，⌘ / Ctrl 单击多选")}}
        >
          <MousePointer2 />
        </button>
        <button
          title="平移画布"
          aria-pressed={panMode} className={panMode ? "on" : ""}
          onClick={() => setHand(true)}
        >
          <Hand />
        </button>
        <em />
        <button title="缩小" disabled={v.z<=0.08} onClick={() => zoom(0.85)}>
          <Minus />
        </button>
        <button onClick={() => zoom(1 / v.z)} title="原始大小">
          {v.z<0.01?"<1":Math.round(v.z * 100)}%
        </button>
        <button title="放大" disabled={v.z>=2.5} onClick={() => zoom(1 / 0.85)}>
          <Plus />
        </button>
        <em />
        <button title="适应窗口" onClick={() => fit()}>
          <Maximize />
        </button>
        <button
          title="自动排列"
          onClick={() => {
            reorder([...order].sort((a, b) => a - b));
            fit(false);
          }}
        >
          <LayoutGrid />
        </button>
      </div>
      <details
        ref={help}
        className="shortcutHelp"
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={(e) => { e.currentTarget.open = false; }}
      >
        <summary>画布快捷键</summary>
      </details>
      <div className="shortcutBar" onPointerDown={(e) => e.stopPropagation()}>
        <span>
          <kbd>左键</kbd> 拖动画布
        </span>
        <span>
          <kbd>右键</kbd> 单列框选
        </span>
        <span>
          <kbd>⌘</kbd>+<kbd>单击</kbd> 多选
        </span>
        <span>
          <kbd>Shift</kbd>+<kbd>单击</kbd> 首尾连选
        </span>
        <span>
          <kbd>⌘</kbd>+<kbd>Z</kbd> 撤销
        </span>
        <span>
          <kbd>⌘</kbd>+<kbd>⇧</kbd>+<kbd>Z</kbd> 恢复
        </span>
        <span>
          <kbd>Space</kbd> 抓手平移
        </span>
        <span>
          <kbd>⌘</kbd>+<kbd>滚轮</kbd> 缩放
        </span>
      </div>
    </div>
  );
}
