import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { Cloud, Download, Trash2, GitBranch, X } from "lucide-react";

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
  close,
  refresh,
}: {
  repo: string;
  branch: RemoteBranch;
  close: () => void;
  refresh: (target?: string, message?: string) => Promise<void>;
}) {
  const [op, setOp] = useState<"checkout" | "fetch" | "delete">("checkout");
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
        {branch.full}
        <i />
        <button title="关闭" disabled={busy} onClick={close}>
          <X />
        </button>
      </h3>
      <div className="actionTabs">
        <button
          disabled={busy}
          className={op === "checkout" ? "chosen" : ""}
          onClick={() => {
            setOp("checkout");
            setError("");
          }}
        >
          <GitBranch size={13} />
          检出到本地
        </button>
        <button
          disabled={busy}
          className={op === "fetch" ? "chosen" : ""}
          onClick={() => {
            setOp("fetch");
            setError("");
          }}
        >
          <Download size={13} />
          获取更新
        </button>
        <button
          disabled={busy}
          className={op === "delete" ? "chosen" : ""}
          onClick={() => {
            setOp("delete");
            setError("");
          }}
        >
          <Trash2 size={13} />
          删除远程分支
        </button>
      </div>
      <p>
        {op === "checkout"
          ? `基于 ${branch.full}（${branch.oid.slice(0, 8)}）创建并切换到本地跟踪分支。`
          : op === "fetch"
            ? `从远程 ${branch.remote} 获取最新分支与提交信息（自动清理已删除的远程引用）。`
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
      {!repo && <p>示例仓库不支持远程操作，请打开本地 Git 仓库。</p>}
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
              : op === "fetch"
                ? "确认获取"
                : "确认删除远程分支"}
        </button>
      </div>
    </dialog>
  );
}
