import { useEffect, useState } from "react";
import { invoke } from "../../lib/gitInvoke";
import { Modal } from "./Actions";
import type { Branch, Commit } from "../../lib/data";

type Check = {
  ancestor: boolean;
  equivalent: string | null;
  repeated: boolean;
  unchecked: boolean;
};
export function BatchPreview({
  repo,
  batch,
  close,
  apply,
  busy,
}: {
  repo: string;
  batch: { source: Branch; target: Branch; commits: Commit[] };
  close: () => void;
  apply: () => void;
  busy: boolean;
}) {
  const { source, target, commits } = batch;
  const [checks, setChecks] = useState<Check[]>();
  const [error, fail] = useState("");
  const [accepted, accept] = useState(false);
  useEffect(() => {
    let live = true;
    invoke<Check[]>("preview_batch_pick", {
      request: {
        path: repo,
        source: source.name,
        target: target.name,
        from: source.oid,
        to: target.oid,
      },
      ids: commits.map((c) => c.oid),
    })
      .then((result) => {
        if (live) setChecks(result);
      })
      .catch((e) => {
        if (live) fail(String(e));
      });
    return () => {
      live = false;
    };
  }, [repo, batch]);
  const risk = checks?.some(
    (c) => c.ancestor || c.equivalent || c.unchecked || c.repeated,
  );
  return (
    <Modal title="批量挑选预览" close={close} busy={busy}>
      <p>
        {source.name} → {target.name} · {commits.length} 个提交，按以下顺序执行
      </p>
      {error ? (
        <p role="alert">{error}</p>
      ) : (
        !checks && <p>正在核对目标分支历史和补丁…</p>
      )}
      <ol className="pickReview">
        {commits.map((c, i) => {
          const check = checks?.[i];
          return (
            <li key={c.oid}>
              <code>{c.oid.slice(0, 8)}</code> {c.title}
              {c.parents.includes(" ") && <small>按第一父提交</small>}
              {check && (
                <div>
                  {check.ancestor ? (
                    <b>目标已包含此提交</b>
                  ) : check.equivalent ? (
                    <b>目标已有等价补丁 · {check.equivalent.slice(0, 8)}</b>
                  ) : check.unchecked ? (
                    <b>未能完整核对补丁</b>
                  ) : (
                    <span>未发现相同补丁</span>
                  )}
                  {check.repeated && <b> · 本批重复补丁</b>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      <p>
        将切换至 {target.name}
        。冲突或空提交可能中断操作，已成功的提交保留，不会推送。
      </p>
      {risk && (
        <>
          <p role="alert">
            历史补丁可能已被回滚。继续可能产生重复改动或空提交，建议返回选区调整。
          </p>
          <label className="groupCheck">
            <input
              type="checkbox"
              checked={accepted}
              onChange={(e) => accept(e.target.checked)}
            />
            仍按原选区逐条挑选
          </label>
        </>
      )}
      <div className="mergeActions">
        <button onClick={close}>取消并保留选区</button>
        <button
          className="primary"
          disabled={busy || !checks || (risk && !accepted)}
          onClick={apply}
        >
          确认挑选
        </button>
      </div>
    </Modal>
  );
}
