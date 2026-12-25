import type { BranchStatus, Commit } from "./data";
export const pitch = 224,
  step = 98,
  top = 136,
  headerOffset = 104;
export type Node = {
  id: string;
  commit: Commit;
  lane: number;
  x: number;
  y: number;
};

// A repeated patch in a lane is ambiguous (e.g. apply, revert, reapply).
// Suppress that match across all lanes so identical OIDs always share a row.
function rowKeys(order: number[], logs: Record<number, Commit[]>, patches: Record<string, string>) {
  const ambiguous = new Set<string>();
  for (const lane of order) {
    const seen = new Set<string>();
    for (const commit of logs[lane] ?? []) {
      const patch = patches[commit.oid];
      if (!patch) continue;
      if (seen.has(patch)) ambiguous.add(patch);
      seen.add(patch);
    }
  }
  return (c: Commit) => {
    const patch = patches[c.oid];
    return patch && !ambiguous.has(patch) ? "p:" + patch : "o:" + c.oid;
  };
}

// Longest Common Subsequence between two commit histories (newest -> oldest).
function matchLCS(a: Commit[], b: Commit[], key: (c: Commit) => string): Array<[Commit, Commit]> {
  const sameCommit = (x: Commit, y: Commit) => key(x) === key(y);
  const m = a.length,
    n = b.length;
  if (!m || !n) return [];
  const dp = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (sameCommit(a[i], b[j])) dp[i][j] = dp[i + 1][j + 1] + 1;
      else dp[i][j] = Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const pairs: Array<[Commit, Commit]> = [];
  let i = 0,
    j = 0;
  while (i < m && j < n) {
    if (sameCommit(a[i], b[j])) {
      pairs.push([a[i], b[j]]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

export type AlignMode = "compare" | "topo";

// Branch-comparison alignment layout:
// Groups equivalent commits across branches (same OID or unambiguous matching patch,
// even if cherry-picked out of chronological order) onto the exact same horizontal row.
function compareLayout(
  order: number[],
  logs: Record<number, Commit[]>,
  keyFor: (c: Commit) => string,
  baseIndex?: number,
) {
  type RowGroup = {
    key: string;
    byLane: Map<number, Commit>;
    minTime: number;
    anchorPos: number;
    firstSeen: number;
  };
  const anchorIdx =
    baseIndex !== undefined && baseIndex >= 0 && order.includes(baseIndex)
      ? baseIndex
      : order[0];

  const groups = new Map<string, RowGroup>();
  let seq = 0;

  // Process anchor branch first so its keys & positions establish the backbone
  const laneOrder =
    anchorIdx !== undefined
      ? [anchorIdx, ...order.filter((i) => i !== anchorIdx)]
      : [...order];

  for (const lane of laneOrder) {
    const list = logs[lane] ?? [];
    list.forEach((c, idx) => {
      const key = keyFor(c);
      let g = groups.get(key);
      if (!g) {
        g = {
          key,
          byLane: new Map(),
          minTime: c.time,
          anchorPos: lane === anchorIdx ? idx : Number.MAX_SAFE_INTEGER,
          firstSeen: seq++,
        };
        groups.set(key, g);
      } else {
        g.minTime = Math.min(g.minTime, c.time);
        if (lane === anchorIdx && idx < g.anchorPos) g.anchorPos = idx;
      }
      if (!g.byLane.has(lane)) g.byLane.set(lane, c);
    });
  }

  // Sort rows by original commit time (descending), breaking ties by anchor order
  const sortedRows = [...groups.values()].sort((a, b) => {
    if (b.minTime !== a.minTime) return b.minTime - a.minTime;
    if (a.anchorPos !== b.anchorPos) return a.anchorPos - b.anchorPos;
    return a.firstSeen - b.firstSeen;
  });

  const nodes = new Map<string, Node>();
  const laneNodes = new Map<number, Node[]>();
  const alignedPairs: Array<{ a: Node; b: Node }> = [];
  const alignedOids = new Set<string>();

  sortedRows.forEach((row, rowIdx) => {
    const y = top + rowIdx * step;
    const rowNodes: Node[] = [];
    for (const lane of order) {
      const c = row.byLane.get(lane);
      if (!c) continue;
      const col = order.indexOf(lane);
      const id = `${lane}:${c.oid}`;
      const node: Node = { id, commit: c, lane, x: col * pitch + 18, y };
      nodes.set(id, node);
      const list = laneNodes.get(lane) ?? [];
      list.push(node);
      laneNodes.set(lane, list);
      rowNodes.push(node);
    }
    if (rowNodes.length >= 2) {
      if (row.byLane.has(baseIndex ?? anchorIdx)) {
        for (const rn of rowNodes) alignedOids.add(rn.commit.oid);
      }
      for (let k = 0; k < rowNodes.length - 1; k++) {
        alignedPairs.push({ a: rowNodes[k], b: rowNodes[k + 1] });
      }
    }
  });

  // In compare mode, each lane draws a clean vertical spine connecting its rows top-to-bottom.
  const nextInLane = new Map<string, Node[]>();
  for (const list of laneNodes.values()) {
    for (let i = 0; i < list.length - 1; i++) {
      nextInLane.set(list[i].id, [list[i + 1]]);
    }
  }

  const headers = new Map<number, number>();
  const tipNode = new Map<number, Node>();
  for (const lane of order) {
    const first = laneNodes.get(lane)?.[0];
    headers.set(lane, (first ? first.y : top) - headerOffset);
    if (first) tipNode.set(lane, first);
  }

  const maxY = sortedRows.length
    ? top + (sortedRows.length - 1) * step
    : top;

  return {
    nodes,
    parents: (n: Node) => nextInLane.get(n.id) ?? [],
    headers,
    tipNode,
    alignedPairs,
    alignedOids,
    width: Math.max(1, order.length) * pitch - 12,
    height: maxY + 48,
  };
}

// Each visible ref has a lane, and equivalent commits (same OID or cherry-picked)
// are aligned on the exact same horizontal row across branches.
type LayoutOptions = {
    baseIndex?: number;
    compare?: Record<string, BranchStatus>;
    names?: string[];
    alignMode?: AlignMode;
    patches?: Record<string, string>;
};
export function layout(order: number[], logs: Record<number, Commit[]>, options?: LayoutOptions) {
  const keyFor = rowKeys(order, logs, options?.patches ?? {});
  if ((options?.alignMode ?? "topo") === "compare") {
    return compareLayout(order, logs, keyFor, options?.baseIndex);
  }
  return topology(order, logs, keyFor, options) ??
    topology(order, logs, c => c.oid, options)!;
}

function topology(order: number[], logs: Record<number, Commit[]>, keyFor: (c: Commit) => string, options?: LayoutOptions) {
  const nodes = new Map<string, Node>();
  const claim = (c: Commit, lane: number, column = order.indexOf(lane)) => {
    if (!nodes.has(c.oid))
      nodes.set(c.oid, {
        id: c.oid,
        commit: c,
        lane,
        x: column * pitch + 18,
        y: top,
      });
  };
  for (const i of order) if (logs[i]?.length) claim(logs[i][0], i);
  // Preserve first-parent lines before assigning merged side histories.
  const all = new Map(
    order.flatMap((i) => logs[i] ?? []).map((c) => [c.oid, c]),
  );
  // Stop at a previously claimed first-parent chain, including another ref.
  const walk = (start: Commit, lane: number, column: number) => {
    let c: Commit | undefined = start;
    while (c && !nodes.has(c.oid)) {
      claim(c, lane, column);
      c = all.get(c.parents.split(" ")[0]);
    }
  };
  for (const i of order) {
    const tip = logs[i]?.[0];
    const parent = tip && all.get(tip.parents.split(" ")[0]);
    if (parent && nodes.get(tip.oid)?.lane === i)
      walk(parent, i, order.indexOf(i));
  }
  // A merged branch can still be in the history after its ref was deleted.
  let columns = order.length;
  for (const n of nodes.values()) {
    for (const id of n.commit.parents.split(" ")) {
      const c = all.get(id);
      if (c && !nodes.has(id)) walk(c, allLane(id), columns++);
    }
  }
  function allLane(id: string) {
    return order.find((i) => logs[i]?.some((c) => c.oid === id))!;
  }
  for (const c of all.values())
    if (!nodes.has(c.oid)) walk(c, allLane(c.oid), columns++);

  const parents = (n: Node) =>
    n.commit.parents
      .split(" ")
      .map((p) => nodes.get(p))
      .filter((p): p is Node => !!p);

  const uf = new Map<string, string>();
  const find = (x: string): string => {
    let r = uf.get(x) ?? x;
    while ((uf.get(r) ?? r) !== r) r = uf.get(r)!;
    let cur = x;
    while ((uf.get(cur) ?? cur) !== r) {
      const nxt = uf.get(cur) ?? cur;
      uf.set(cur, r);
      cur = nxt;
    }
    return r;
  };
  const union = (a: string, b: string) => {
    const ra = find(a),
      rb = find(b);
    if (ra !== rb) uf.set(rb, ra);
  };

  const anchorIdx =
    options?.baseIndex !== undefined &&
    options.baseIndex >= 0 &&
    order.includes(options.baseIndex)
      ? options.baseIndex
      : order[0];

  const alignedPairs: Array<{ a: Node; b: Node }> = [];
  const alignedOids = new Set<string>();

  if (anchorIdx !== undefined && logs[anchorIdx]?.length) {
    const anchorLog = logs[anchorIdx];
    for (const i of order) {
      if (i === anchorIdx || !logs[i]?.length) continue;
      for (const [ca, cb] of matchLCS(anchorLog, logs[i], keyFor)) {
        if (ca.oid === cb.oid) continue;
        const na = nodes.get(ca.oid);
        const nb = nodes.get(cb.oid);
        if (!na || !nb || na.x === nb.x) continue;
        union(ca.oid, cb.oid);
        alignedPairs.push({ a: na, b: nb });
        alignedOids.add(ca.oid);
        alignedOids.add(cb.oid);
      }
    }
  }

  const groupIds = new Set<string>();
  const groupMembers = new Map<string, Node[]>();
  for (const n of nodes.values()) {
    const g = find(n.commit.oid);
    groupIds.add(g);
    const list = groupMembers.get(g) ?? [];
    list.push(n);
    groupMembers.set(g, list);
  }

  const groupParents = new Map<string, Set<string>>();
  const groupChildren = new Map<string, Set<string>>();
  for (const g of groupIds) {
    groupParents.set(g, new Set());
    groupChildren.set(g, new Set());
  }
  for (const n of nodes.values()) {
    const gn = find(n.commit.oid);
    for (const p of parents(n)) {
      const gp = find(p.commit.oid);
      if (gn !== gp) {
        groupParents.get(gn)!.add(gp);
        groupChildren.get(gp)!.add(gn);
      }
    }
  }

  const remaining = new Map<string, number>();
  const queue: string[] = [];
  for (const g of groupIds) {
    const deg = groupParents.get(g)!.size;
    remaining.set(g, deg);
    if (deg === 0) queue.push(g);
  }

  const level = new Map<string, number>();
  const usedInCol = new Map<number, Set<number>>();
  const placeGroup = (g: string) => {
    let lv = 0;
    for (const gp of groupParents.get(g)!) {
      lv = Math.max(lv, (level.get(gp) ?? 0) + 1);
    }
    const members = groupMembers.get(g)!;
    while (members.some((m) => usedInCol.get(m.x)?.has(lv))) lv++;
    for (const m of members) {
      let colSet = usedInCol.get(m.x);
      if (!colSet) {
        colSet = new Set();
        usedInCol.set(m.x, colSet);
      }
      colSet.add(lv);
    }
    level.set(g, lv);
  };

  for (const g of queue) {
    placeGroup(g);
    for (const gc of groupChildren.get(g)!) {
      const left = (remaining.get(gc) ?? 1) - 1;
      remaining.set(gc, left);
      if (left === 0) queue.push(gc);
    }
  }
  // Cross-lane constraints must never override a real parent edge.
  if (alignedPairs.length && (level.size !== groupIds.size ||
      [...nodes.values()].some(n => parents(n).some(p => find(n.id) === find(p.id))))) {
    return null;
  }
  for (const g of groupIds) {
    if (!level.has(g)) placeGroup(g);
  }

  if (
    options?.baseIndex !== undefined &&
    options.baseIndex >= 0 &&
    options.compare &&
    options.names
  ) {
    const baseTip = logs[options.baseIndex]?.[0];
    const baseGroup = baseTip ? find(baseTip.oid) : undefined;
    const baseTipLevel = baseGroup ? level.get(baseGroup) : undefined;
    if (baseGroup && baseTipLevel !== undefined) {
      const visited = new Set<string>();
      const components: string[][] = [];
      for (const g of groupIds) {
        if (visited.has(g)) continue;
        const comp: string[] = [];
        const stack = [g];
        visited.add(g);
        while (stack.length) {
          const cur = stack.pop()!;
          comp.push(cur);
          for (const gp of groupParents.get(cur)!) {
            if (!visited.has(gp)) {
              visited.add(gp);
              stack.push(gp);
            }
          }
          for (const gc of groupChildren.get(cur)!) {
            if (!visited.has(gc)) {
              visited.add(gc);
              stack.push(gc);
            }
          }
        }
        components.push(comp);
      }
      for (const comp of components) {
        if (comp.includes(baseGroup)) continue;
        const compSet = new Set(comp);
        const refIdx = order.find(
          (i) => logs[i]?.[0] && compSet.has(find(logs[i][0].oid)),
        );
        if (refIdx === undefined) continue;
        const name = options.names[refIdx];
        const st = name ? options.compare[name] : undefined;
        const tipLv = level.get(find(logs[refIdx][0].oid));
        if (!st || tipLv === undefined) continue;
        const desired =
          baseTipLevel + Math.max(-10, Math.min(10, st.ahead - st.behind));
        const shift = desired - tipLv;
        if (shift !== 0) {
          for (const g of comp) {
            level.set(g, (level.get(g) ?? 0) + shift);
          }
        }
      }
    }
  }

  let maxLevel = 0;
  for (const lv of level.values()) maxLevel = Math.max(maxLevel, lv);
  let maxY = top;
  for (const n of nodes.values()) {
    const lv = level.get(find(n.commit.oid)) ?? 0;
    n.y = top + (maxLevel - lv) * step;
    if (n.y > maxY) maxY = n.y;
  }

  const headers = new Map<number, number>();
  const tipNode = new Map<number, Node>();
  for (const i of order) {
    const tip = logs[i]?.[0] && nodes.get(logs[i][0].oid);
    headers.set(i, (tip ? tip.y : top) - headerOffset);
    if (tip) tipNode.set(i, tip);
  }

  return {
    nodes,
    parents,
    headers,
    tipNode,
    alignedPairs,
    alignedOids,
    width: Math.max(1, columns) * pitch - 12,
    height: maxY + 48,
  };
}

// A selection belongs to one source lane. Always replay in reverse log order,
// even when patch alignment puts a newer commit below an older one.
export function selectedCommits(ids: Set<string>, nodes: Map<string, Node>, logs: Record<number,Commit[]>) {
  const picked = [...ids].map(id=>nodes.get(id));
  const first = picked[0];
  if (!first || picked.some(node=>node?.lane !== first.lane)) return null;
  const oids = new Set(picked.map(n=>n!.commit.oid));
  const commits = (logs[first.lane] ?? []).filter(c=>oids.has(c.oid)).reverse();
  return commits.length === ids.size ? {sourceLane:first.lane,commits} : null;
}

export function fitView(width:number,height:number,tree:{width:number;height:number},all:boolean){
  const room = Math.max(1,height-154);
  const scale = Math.min(1.15,Math.max(1,width-36)/tree.width,room/tree.height);
  const z = all ? scale : Math.max(0.78,scale);
  return {z,x:Math.max(18,(width-tree.width*z)/2),y:66+Math.max(0,(room-tree.height*z)/2)};
}
