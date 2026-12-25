import { useEffect, useRef, useState } from "react";
import { invoke } from "../../lib/gitInvoke";
import { GitCompareArrows, X } from "lucide-react";
import { parse, type Branch, type Commit } from "../../lib/data";
import { each, readRepository } from "../../lib/repository";
import { ReviewPreview } from "./ReviewPreview";
import type { RemoteBranch, RemoteInfo } from "./Remote";

type Delta = {
  incoming: number;
  outgoing: number;
  base: string;
  commits: string;
};
export type Incoming = { remote: RemoteBranch; count: number; items: Commit[] };
const parsePage = (text: string) =>
  text.trimEnd().split("\n").filter(Boolean).map(parse);
const delta = (
  path: string,
  local: string,
  tip: string,
  skip = 0,
  limit = 60,
) =>
  readRepository(() =>
    invoke<Delta>("remote_delta", { path, local, tip, skip, limit }),
  );

export function useTracking(
  repo: string,
  info: RemoteInfo | null,
  rows: Branch[],
  order: number[],
) {
  const [pending, setPending] = useState<Map<number, Incoming>>(new Map());
  useEffect(() => {
    let live = true;
    setPending(new Map());
    if (!info || !repo) return;
    const lookup = new Map(info.tracking);
    const branches = new Map(info.branches.map((rb) => [rb.full, rb]));
    const jobs = new Map<string, Promise<Delta>>();
    const result = new Map<number, Incoming>();
    void each(
      order,
      async (i) => {
        const local = rows[i],
          remote = branches.get(lookup.get(local.name) ?? "");
        if (!remote || local.oid === remote.oid) return;
        const key = local.oid + ":" + remote.oid;
        if (!jobs.has(key))
          jobs.set(key, delta(repo, local.oid, remote.oid, 0, 3));
        try {
          const data = await jobs.get(key)!;
          if (data.incoming)
            result.set(i, {
              remote,
              count: data.incoming,
              items: parsePage(data.commits),
            });
        } catch {
          // A concurrent fetch may invalidate this tracking snapshot. Never infer a zero count.
        }
      },
      () => live,
    ).then(() => {
      if (live) setPending(result);
    });
    return () => {
      live = false;
    };
  }, [repo, info, rows, order]);
  return pending;
}

export function RemoteCompare({
  repo,
  local,
  remote,
  close,
  pull,
}: {
  repo: string;
  local: Branch;
  remote: RemoteBranch;
  close: () => void;
  pull: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [reverse, setReverse] = useState(false),
    [busy, setBusy] = useState(true);
  const [data, setData] = useState<Delta>(),
    [commits, setCommits] = useState<Commit[]>([]);
  const [error, setError] = useState("");
  const [start, tip] = reverse ? [remote, local] : [local, remote];
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  useEffect(() => {
    let live = true;
    setBusy(true);
    setData(undefined);
    setError("");
    setCommits([]);
    delta(repo, start.oid, tip.oid)
      .then((next) => {
        if (live) {
          setData(next);
          setCommits(parsePage(next.commits));
        }
      })
      .catch((e) => {
        if (live) setError(String(e));
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [repo, start.oid, tip.oid]);
  async function more() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const page = await delta(repo, start.oid, tip.oid, commits.length);
      setCommits((old) => old.concat(parsePage(page.commits)));
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <dialog
      className="reviewDialog pullDialog"
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="reviewDialogHead">
        <h3>
          <GitCompareArrows /> {local.name} 与 {remote.full} <i />
          <button title="关闭" onClick={close}>
            <X />
          </button>
        </h3>
        <div className="reviewDialogMeta">
          <button
            className={!reverse ? "chosen" : ""}
            disabled={busy}
            onClick={() => setReverse(false)}
          >
            远程独有 {data && (reverse ? data.outgoing : data.incoming)}
          </button>
          <button
            className={reverse ? "chosen" : ""}
            disabled={busy}
            onClick={() => setReverse(true)}
          >
            本地独有 {data && (reverse ? data.incoming : data.outgoing)}
          </button>
          <span className="reviewMuted">
            按提交历史统计 · 文件为两端净差异（已获取版本）
          </span>
        </div>
      </div>
      {data ? (
        <ReviewPreview
          key={tip.oid}
          repo={repo}
          commits={commits}
          summaryLabel={reverse ? local.name : remote.full}
          summaryBase={start.oid}
          summaryTitle="两端净差异"
          summaryTip={tip.oid}
          pull={{ total: data.incoming, loading: busy, more, conflicts: [] }}
        />
      ) : (
        <div className="conflictEmpty">
          {busy ? "正在比较分支…" : "无法比较分支"}
        </div>
      )}
      {error && (
        <p className="reviewAlert" role="alert">
          {error}
        </p>
      )}
      <div className="conflictFooter">
        <i />
        <button onClick={close}>关闭</button>
        {local.head && (
          <button className="primary" onClick={pull}>
            拉取到 {local.name}…
          </button>
        )}
      </div>
    </dialog>
  );
}
