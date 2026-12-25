import { invalidBranch } from "../../lib/workModel";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../../lib/gitInvoke";
import {
  AlertTriangle,
  ArrowUpFromLine,
  Cloud,
  GitBranch,
  Loader2,
  X,
} from "lucide-react";
import { parse, type Commit } from "../../lib/data";
import { ReviewPreview } from "./ReviewPreview";

export type RemoteEntry = { name: string };
export type RemoteBranch = {
  full: string;
  remote: string;
  name: string;
  oid: string;
  title: string;
  author: string;
  time: number;
};
export type RemoteInfo = {
  remotes: RemoteEntry[];
  tracking: [string, string][];
  branches: RemoteBranch[];
  upstream: string;
  ahead: number;
  behind: number;
};

export function RemoteDialog({
  repo,
  branch,
  op,
  close,
  refresh,
}: {
  repo: string;
  branch: RemoteBranch;
  op: "checkout" | "delete";
  close: () => void;
  refresh: (target?: string, message?: string) => Promise<void>;
}) {
  const [localName, setLocalName] = useState(branch.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);

  async function apply() {
    if (busy || !repo) return;
    setBusy(true);
    setError("");
    try {
      const msg = await invoke<string>("remote_action", {
        path: repo,
        op,
        remote: branch.remote,
        branch: branch.name,
        local: op === "checkout" ? localName.trim() : "",
      });
      close();
      void refresh(op === "checkout" ? localName.trim() || branch.name : undefined, msg);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      className="mergeDialog"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <h3>
        <Cloud size={16} />
        {op === "checkout" ? "检出远程分支" : "删除远程分支"} · {branch.full}
        <i />
        <button title="关闭" disabled={busy} onClick={close}>
          <X />
        </button>
      </h3>
      <p>
        {op === "checkout"
          ? `基于 ${branch.full}（${branch.oid.slice(0, 8)}）创建并切换到本地跟踪分支。`
          : `将直接从远程仓库 ${branch.remote} 删除分支 ${branch.name}，此操作会影响协作者，请谨慎确认。`}
      </p>
      {op === "checkout" && (
        <label>
          <GitBranch size={14} />
          <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
            autoFocus
            disabled={busy}
            placeholder="本地分支名"
            value={localName}
            onChange={(e) => {setError("");setLocalName(e.target.value);}}
          />
        </label>
      )}
      {op === "checkout" && localName && invalidBranch(localName) && <p role="alert">分支名无效</p>}
      {error && <p role="alert">{error}</p>}
      <div className="mergeActions">
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button
          className={op === "delete" ? "danger" : "primary"}
          disabled={!repo || busy || (op === "checkout" && invalidBranch(localName))}
          onClick={apply}
        >
          {busy
            ? "执行中…"
            : op === "checkout"
              ? "确认检出"
              : "确认删除远程分支"}
        </button>
      </div>
    </dialog>
  );
}

export type PushTarget = {
  ahead: number | null;
  endpoint: string;
  remote: string;
  branch: string;
  destination: string;
  head: string;
  track: boolean;
};

type PushPreviewData = { base_oid: string; commits: string };

export function PushDialog({
  repo,
  target,
  close,
  confirm,
}: {
  repo: string;
  target: PushTarget;
  close: () => void;
  confirm: () => void;
}) {
  const destination = target.remote + "/" + target.destination;
  const modal = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<PushPreviewData | null>(null);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [loading, setLoading] = useState(true);
  const [attempt, retry] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    let live = true;
    invoke<PushPreviewData>("push_preview", { path: repo, target })
      .then((res) => {
        if (!live) return;
        setData(res);
        setCommits(
          res.commits
            ? res.commits.trimEnd().split("\n").filter(Boolean).map(parse)
            : [],
        );
      })
      .catch((e) => {
        if (live) setError(String(e));
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
      el.close();
    };
  }, [repo, target, attempt]);

  return (
    <dialog
      ref={modal}
      className="reviewDialog"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="reviewDialogHead">
        <h3>
          <ArrowUpFromLine size={16} />
          将提交推送到 {destination}
          <i />
          <button title="关闭" onClick={close}>
            <X />
          </button>
        </h3>
        <div className="reviewDialogMeta">
          {error ? (
            <span className="reviewAlert">
              <AlertTriangle size={14} /> {error}
            </span>
          ) : loading ? (
            <span className="reviewMuted">
              <Loader2 size={13} className="spin" /> 正在分析待推送提交…
            </span>
          ) : data ? (
            <span>
              {target.branch} · {target.head.slice(0, 8)} → {destination}
              {target.track && " · 设置上游"}
              {target.ahead == null
                ? " · 无跟踪记录，待推送数未知，以下显示本地历史"
                : ` · 按本地跟踪记录预计 ${target.ahead} 个提交`}
              {(target.ahead ?? 0) > 60 && "（列表仅显示最近 60 条）"}
            </span>
          ) : null}
        </div>
      </div>

      {loading ? (
        <div className="conflictEmpty">
          <Loader2 size={18} className="spin" />
          <span>正在读取待推送提交与变更文件…</span>
        </div>
      ) : data && commits.length > 0 ? (
        <ReviewPreview
          repo={repo}
          summaryLabel={`${target.branch} → ${destination}`}
          summaryBase={data.base_oid}
          summaryTip={target.head}
          commits={commits}
        />
      ) : (
        <div className="conflictEmpty">
          {error ? (
            <button onClick={() => {
              setLoading(true);
              setError("");
              retry(n => n + 1);
            }}>重新预览</button>
          ) : <span>当前分支没有待推送的新提交</span>}
        </div>
      )}

      <div className="conflictFooter">
        <span className="resolveProgress">
          单击左侧提交查看该提交文件 · 双击右侧文件并排对比代码
        </span>
        <i />
        <button onClick={close}>
          取消
        </button>
        <button
          className="primary"
          disabled={loading || !data || !!error || (target.ahead === 0 && !target.track)}
          onClick={confirm}
        >
          <ArrowUpFromLine size={14} />
          确认推送
        </button>
      </div>
    </dialog>
  );
}
