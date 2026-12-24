import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  AlertTriangle,
  ArrowUpFromLine,
  Cloud,
  GitBranch,
  Loader2,
  X,
} from "lucide-react";
import { parse, type Commit } from "./data";
import { ReviewPreview } from "./ReviewPreview";

export type RemoteEntry = { name: string; url: string };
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
          <input
            autoFocus
            disabled={busy}
            placeholder="本地分支名"
            value={localName}
            onChange={(e) => setLocalName(e.target.value)}
          />
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      <div className="mergeActions">
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button
          className={op === "delete" ? "danger" : "primary"}
          disabled={!repo || busy || (op === "checkout" && !localName.trim())}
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

type PushPreviewData = {
  branch: string;
  remote: string;
  upstream: string;
  base_oid: string;
  head_oid: string;
  commits: string;
};

export function PushDialog({
  repo,
  remote,
  close,
  refresh,
}: {
  repo: string;
  remote: string;
  close: () => void;
  refresh: (target?: string, message?: string) => Promise<void>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [data, setData] = useState<PushPreviewData | null>(null);
  const [commits, setCommits] = useState<Commit[]>([]);
  const [loading, setLoading] = useState(true);
  const [pushing, setPushing] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    let live = true;
    invoke<PushPreviewData>("push_preview", { path: repo, remote })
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
  }, [repo, remote]);

  async function confirmPush() {
    if (!data || pushing) return;
    setPushing(true);
    setError("");
    try {
      const msg = await invoke<string>("remote_action", {
        path: repo,
        op: "push",
        remote: data.remote,
        branch: data.branch,
        local: "",
      });
      close();
      void refresh(data.branch, msg);
    } catch (e) {
      setError(String(e));
    } finally {
      setPushing(false);
    }
  }

  return (
    <dialog
      ref={modal}
      className="reviewDialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!pushing) close();
      }}
    >
      <div className="reviewDialogHead">
        <h3>
          <ArrowUpFromLine size={16} />
          将提交推送到 {data?.remote || remote || "origin"}
          <i />
          <button title="关闭" disabled={pushing} onClick={close}>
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
              {data.branch} → {data.remote} : {data.branch}
              {!data.base_oid && (
                <small className="badge ahead" style={{ marginLeft: 8 }}>
                  新远程分支
                </small>
              )}
              {data.base_oid && commits.length === 0 && "（远程已是最新，无待推送提交）"}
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
          summaryLabel={`${data.branch} → ${data.remote} : ${data.branch}`}
          summaryBase={data.base_oid}
          summaryTip={data.head_oid}
          commits={commits}
        />
      ) : (
        <div className="conflictEmpty">
          <span>当前分支没有待推送的新提交</span>
        </div>
      )}

      <div className="conflictFooter">
        <span className="resolveProgress">
          单击左侧提交查看该提交文件 · 双击右侧文件并排对比代码
        </span>
        <i />
        <button disabled={pushing} onClick={close}>
          取消
        </button>
        <button
          className="primary"
          disabled={pushing || loading || !data || (!!data.base_oid && commits.length === 0)}
          onClick={confirmPush}
        >
          {pushing ? (
            <>
              <Loader2 size={14} className="spin" />
              正在推送…
            </>
          ) : (
            <>
              <ArrowUpFromLine size={14} />
              推送 (P)
            </>
          )}
        </button>
      </div>
    </dialog>
  );
}
