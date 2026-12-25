import { mergeLabel } from "../../lib/workModel";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../../lib/gitInvoke";
import { GitMerge, X, AlertTriangle, Loader2 } from "lucide-react";
import { parse, type Branch, type Commit } from "../../lib/data";
import type { ConflictRequest } from "./ConflictMerge";
import { ReviewPreview } from "./ReviewPreview";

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
  const direction = mergeLabel(source.name, target.name);
  const request = {
    path: repo,
    source: source.name,
    target: target.name,
    from: source.oid,
    to: target.oid,
  };
  const modal = useRef<HTMLDialogElement>(null);
  const [plan, set] = useState<Plan>(),
    [commits, setCommits] = useState<Commit[]>([]),
    [error, fail] = useState(""),
    [working, busy] = useState(false);

  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState("");
  async function page(skip: number) {
    setLoading(true);
    setListError("");
    try {
      const raw = await invoke<string>("commit_list", {
        path: repo,
        base: target.oid,
        tip: source.oid,
        skip,
      });
      const items = raw.trimEnd().split("\n").filter(Boolean).map(parse);
      setCommits((old) => (skip ? old.concat(items) : items));
    } catch (e) {
      setListError(String(e));
    } finally {
      setLoading(false);
    }
  }
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    let live = true;
    if (repo) {
      invoke<Plan>("preview_merge", { request })
        .then((p) => {
          if (live) set(p);
        })
        .catch((e) => {
          if (live) fail(String(e));
        });
      void page(0);
    }
    return () => {
      live = false;
      el.close();
    };
  }, [attempt]);

  const changes = plan?.files.split("\n").filter(Boolean) ?? [];
  const breakdown = [
    ["A", "新增"],
    ["D", "删除"],
    ["M", "修改"],
    ["R", "重命名"],
  ]
    .map(([key, label]) => {
      const n = changes.filter((line) => line.startsWith(key)).length;
      return n ? label + " " + n : "";
    })
    .filter(Boolean)
    .join("、");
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
      set(undefined);
      void refresh(false);
    } finally {
      busy(false);
    }
  }

  return (
    <dialog
      ref={modal}
      className="reviewDialog pullDialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!working) close();
      }}
    >
      <div className="reviewDialogHead">
        <h3>
          <GitMerge size={16} />
          {direction}
          <i />
          <button title="关闭" disabled={working} onClick={close}>
            <X />
          </button>
        </h3>
        <div className="reviewDialogMeta mergeDirection">
          <strong>
            源 · {source.name}
            {plan?.current === source.name && "（当前）"}
          </strong>
          <span>→</span>
          <strong>
            目标 · {target.name}
            {plan?.current === target.name && "（当前）"}
          </strong>
          {plan && ![source.name, target.name].includes(plan.current) && (
            <small>当前 · {plan.current}</small>
          )}
        </div>
        <div className="reviewDialogMeta">
          {error ? (
            <span className="reviewAlert">
              <AlertTriangle size={14} /> {error}
            </span>
          ) : !plan ? (
            <span className="reviewMuted">
              <Loader2 size={13} className="spin" /> 正在检查工作区与合并冲突…
            </span>
          ) : plan.kind === "same" ? (
            <span>
              目标分支 {target.name} 已包含 {source.name} 的全部提交，无需合并。
            </span>
          ) : plan.kind === "conflict" ? (
            <span className="reviewAlert">
              <AlertTriangle size={14} />{" "}
              预计存在合并冲突，请点击右下角「打开三栏冲突对比解决」。
            </span>
          ) : (
            <span>
              {plan.current !== target.name
                ? `将从 ${plan.current} 切换到 ${target.name}，`
                : "将在当前分支"}
              {plan.kind === "ff" ? "快进合并" : "创建合并提交"}，引入{" "}
              <b>{plan.count}</b> 个源分支独有提交（含等价补丁），不会自动推送。
            </span>
          )}
        </div>
        {plan && plan.kind !== "same" && (
          <div className="reviewDialogMeta mergeFacts">
            {plan.kind === "conflict"
              ? `将引入 ${plan.count} 个源分支独有提交 · ${changes.length} 个冲突文件，解决前无法确定净变化`
              : `相对目标分支，合并后净变化 ${changes.length} 个文件${breakdown ? " · " + breakdown : ""}${!plan.files ? " · 仅更新提交历史" : ""}${plan.kind === "merge" ? " · 另建 1 个合并提交" : ""}`}
          </div>
        )}
        {listError && <p role="alert">提交清单读取失败 · {listError}</p>}
      </div>

      {plan && plan.kind !== "same" ? (
        <ReviewPreview
          repo={repo}
          summaryLabel={`${source.name} → ${target.name}`}
          summaryBase={target.oid}
          summaryTip={plan.kind === "conflict" ? source.oid : plan.tree}
          summaryTitle={
            plan.kind === "conflict"
              ? "两端文件差异（非合并结果）"
              : "合并后净变化"
          }
          pull={{
            total: plan.count,
            loading,
            more: () => void page(commits.length),
            conflicts: plan.kind === "conflict" ? plan.files.split("\n") : [],
          }}
          summaryFilesRaw={plan.kind === "conflict" ? undefined : plan.files}
          commits={commits}
        />
      ) : (
        <div className="conflictEmpty">
          {!plan && !error ? (
            <>
              <Loader2 size={18} className="spin" />
              <span>正在分析提交与文件变更…</span>
            </>
          ) : error ? (
            <button
              disabled={working}
              onClick={() => {
                fail("");
                setCommits([]);
                retry((n) => n + 1);
              }}
            >
              重新预览
            </button>
          ) : (
            <span>无可合并的新提交</span>
          )}
        </div>
      )}

      <div className="conflictFooter">
        <span className="resolveProgress">
          单击左侧提交查看该提交文件 · 双击右侧文件并排对比代码
        </span>
        <i />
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
            <GitMerge size={14} />
            打开三栏冲突对比解决
          </button>
        )}
        {allowed && (
          <button
            className="primary"
            disabled={working || loading || !!listError}
            onClick={apply}
          >
            {working ? (
              <Loader2 size={14} className="spin" />
            ) : (
              <GitMerge size={14} />
            )}
            {working ? "正在合并…" : direction}
          </button>
        )}
      </div>
    </dialog>
  );
}
