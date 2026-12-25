import { useEffect, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { invoke } from "../lib/gitInvoke";
import type { WorkSnapshot } from "../components/work/WorkView";

// Serialize listener replacement so a late registration cannot follow an old repo.
let registration = Promise.resolve();
export function useWorkStatus(repo: string) {
  const [state, set] = useState<{
    repo: string;
    snapshot?: WorkSnapshot;
    error: string;
    time: number;
    loading: boolean;
  }>({ repo: "", error: "", time: 0, loading: false });
  const refresh = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    let live = true,
      queued = false;
    let running: Promise<void> | undefined;
    let delay = 0,
      deadline = 0;
    const clear = () => {
      window.clearTimeout(delay);
      window.clearTimeout(deadline);
      deadline = 0;
    };
    function reload(): Promise<void> {
      clear();
      if (!live || !repo) return Promise.resolve();
      if (running) {
        queued = true;
        return running;
      }
      running = (async () => {
        do {
          queued = false;
          set((old) =>
            old.repo === repo
              ? { ...old, loading: true }
              : { repo, loading: true, time: 0, error: "" },
          );
          try {
            const snapshot = await invoke<WorkSnapshot>("work_status", {
              path: repo,
            });
            if (live)
              set({
                repo,
                snapshot,
                error: "",
                time: Date.now(),
                loading: false,
              });
          } catch (e) {
            if (live)
              set((old) => ({
                ...old,
                loading: false,
                error: String(e) || "读取失败",
              }));
          }
        } while (queued && live);
        running = undefined;
      })();
      return running;
    }
    refresh.current = reload;
    function schedule() {
      if (!live || document.hidden) return;
      window.clearTimeout(delay);
      delay = window.setTimeout(reload, 300);
      if (!deadline) deadline = window.setTimeout(reload, 1500);
    }

    const resume = () => {
      if (!document.hidden) void reload();
    };
    let fallback = 0;
    if (repo) {
      const changes = new Channel<null>();
      changes.onmessage = schedule;
      registration = registration.then(async () => {
        if (!live) return;
        try {
          await invoke("watch_work", { path: repo, changes });
          if (live) schedule();
        } catch {
          if (live) fallback = window.setInterval(resume, 3000);
        }
      });
      window.addEventListener("focus", resume);
      document.addEventListener("visibilitychange", resume);
    }
    return () => {
      live = false;
      clear();
      window.clearInterval(fallback);
      window.removeEventListener("focus", resume);
      document.removeEventListener("visibilitychange", resume);
      if (repo)
        registration = registration
          .then(() =>
            invoke<void>("watch_work", { path: "", changes: new Channel() }),
          )
          .catch(() => {});
    };
  }, [repo]);
  return {
    workSnap: state.repo === repo ? state.snapshot : undefined,
    workError: state.repo === repo ? state.error : "",
    workLoading: state.loading,
    workTime:
      state.repo === repo && state.time
        ? new Date(state.time).toLocaleTimeString()
        : "",
    reloadWork: () => refresh.current(),
  };
}
