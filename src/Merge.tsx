import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { GitMerge, ArrowRight, X, AlertTriangle, Loader2 } from "lucide-react";
import type { Branch } from "./data";
import type { ConflictRequest } from "./ConflictMerge";
type Plan = {
  current: string;
  head: string;
  kind: "same" | "ff" | "merge" | "conflict";
  count: number;
  files: string;
  tree: string;
};
export type Pair = { source: Branch; target: Branch };
export function Merge({
  pair,
  repo,
  close,
  refresh,
  resolveConflict,
}: {
  pair: Pair;
  repo: string;
  close: () => void;
  refresh: (success: boolean) => Promise<void>;
  resolveConflict: (req: ConflictRequest) => void;
}) {
  const { source, target } = pair;
  const request = {
    path: repo,
    source: source.name,
    target: target.name,
    from: source.oid,
    to: target.oid,
  };
  const modal = useRef<HTMLDialogElement>(null);
  const [plan, set] = useState<Plan>(),
    [error, fail] = useState(""),
    [working, busy] = useState(false);
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    let live = true;
    if (repo)
      invoke<Plan>("preview_merge", { request })
        .then((p) => {
          if (live) set(p);
        })
        .catch((e) => {
          if (live) fail(String(e));
        });
    return () => {
      live = false;
      el.close();
    };
  }, []);
  const allowed =
    plan && (plan.kind === "ff" || plan.kind === "merge") && !error;
  async function apply() {
    if (!allowed || working) return;
    busy(true);
    try {
      await invoke("apply_merge", { request, plan });
      close();
      void refresh(true);
    } catch (e) {
      fail("合并未按预期完成，请检查当前分支和工作区。\n" + String(e));
      void refresh(false);
    } finally {
      busy(false);
    }
  }
  return (
    <dialog
      ref={modal}
      className="mergeDialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) close();
      }}
    >
      <h3>
        <GitMerge />
        合并预览
        <i />
        <button title="关闭" disabled={working} onClick={close}>
          <X />
        </button>
      </h3>
      <div className="direction">
        <div>
          源分支<strong>{source.name}</strong>
          <code>{source.oid.slice(0, 8)}</code>
        </div>
        <ArrowRight />
        <div>
          目标分支<strong>{target.name}</strong>
          <code>{target.oid.slice(0, 8)}</code>
        </div>
      </div>
      {!repo ? (
        <p>
          示例仓库仅演示合并方向。请用右上角的文件夹打开本地 Git
          仓库，再拖动合并。
        </p>
      ) : error ? (
        <p role="alert">
          <AlertTriangle /> {error}
        </p>
      ) : !plan ? (
        <p>正在检查工作区与合并冲突…</p>
      ) : (
        <>
          {plan.kind === "same" ? (
            <p>目标分支已包含源分支的全部提交，无需合并。</p>
          ) : plan.kind === "conflict" ? (
            <p role="alert">
              预计存在合并冲突，已阻止执行。请先处理以下文件的冲突。
            </p>
          ) : (
            <>
              <p>
                {plan.current !== target.name
                  ? "将从 " + plan.current + " 切换到 " + target.name + "，然后"
                  : "将在当前分支"}
                {plan.kind === "ff" ? "快进合并" : "创建合并提交"}，引入{" "}
                {plan.count} 个提交。完成后停留在 {target.name}，不会推送远程。
              </p>
              <h4>目标分支文件变化</h4>
            </>
          )}
          {plan.kind !== "same" && (
            <pre>{plan.files || "没有文件内容变化"}</pre>
          )}
        </>
      )}
      <div className="mergeActions">
        <button disabled={working} onClick={close}>
          {allowed ? "取消" : "关闭"}
        </button>
        {plan?.kind === "conflict" && (
          <button
            className="primary"
            onClick={() => {
              close();
              resolveConflict(request);
            }}
          >
            <GitMerge />
            打开三栏冲突对比解决
          </button>
        )}
        {allowed && (
          <button className="primary" disabled={working} onClick={apply}>
            {working ? <Loader2 size={14} className="spin" /> : <GitMerge />}
            {working ? "正在合并…" : "确认合并"}
          </button>
        )}
      </div>
    </dialog>
  );
}
