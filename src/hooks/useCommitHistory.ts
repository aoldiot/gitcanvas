import { useEffect, useMemo, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { Commit } from "../lib/data";

type Candidate = { lane: number; targetTip: string; commit: Commit };
type Relation = { oid: string; commits: string[]; full: boolean; current: boolean };
type Query = { tip: string; sources: string[]; history: string[] };

// Key requests by loaded IDs, independent of pan, layout and selection.
export function useCommitHistory(
  repo: string, visible: boolean, candidates: Candidate[], logs: Record<number, Commit[]>,
) {
  const request = useMemo(() => {
    const groups = new Map<string, { sources: Set<string>; history: string[] }>();
    for (const { lane, targetTip, commit } of candidates) {
      if (!groups.has(targetTip)) {
        groups.set(targetTip, { sources: new Set(), history: (logs[lane] ?? []).map(c => c.oid) });
      }
      groups.get(targetTip)!.sources.add(commit.oid);
    }
    return JSON.stringify([...groups].map(([tip, g]) => ({ tip, sources: [...g.sources].sort(), history: g.history })));
  }, [candidates, logs]);
  const [result, setResult] = useState(new Map<string, Relation>());
  useEffect(() => {
    if (!visible || !repo) return;
    let cancelled = false;
    const groups: Query[] = JSON.parse(request);
    const next = new Map<string, Relation>();
    setResult(new Map());
    async function load() {
      for (const query of groups) {
        if (cancelled) return;
        if (!query.history.length) continue;
        try {
          const hits = await invoke<Relation[]>("commit_history", { path: repo, ...query });
          if (cancelled) return;
          for (const hit of hits) next.set(hit.oid + ":" + query.tip, hit);
          setResult(new Map(next));
        } catch (error) {
          console.warn("历史包含检测未完成", error);
        }
      }
    }
    void load();
    return () => { cancelled = true; };
  }, [repo, visible, request]);
  return result;
}
