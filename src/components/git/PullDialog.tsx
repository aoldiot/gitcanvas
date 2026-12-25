import { mergeLabel } from "../../lib/workModel";
import { useEffect, useRef, useState } from "react";
import { invoke } from "../../lib/gitInvoke";
import {
  ArrowDownToLine,
  ArrowRight,
  Loader2,
  RefreshCw,
  Undo2,
  X,
} from "lucide-react";
import { Modal } from "./Actions";
import {
  ConflictMerge,
  type ConflictFile,
  type Resolution,
} from "./ConflictMerge";
import { parse, type Commit } from "../../lib/data";
import { ReviewPreview } from "./ReviewPreview";

export type PullStrategy = "merge" | "ff" | "rebase";
export type PullOptions = {
  current: string;
  head: string;
  remotes: string[];
  remote: string;
  branch: string;
  strategy: PullStrategy;
  restore: string | null;
};
export type PullPreview = {
  token: number;
  tip: string;
  base: string;
  result: string | null;
  force_merge: boolean;
  preserve_merges: boolean;
  incoming: number;
  local: number;
  commits: string;
  conflict_commit: string;
  files: ConflictFile[];
  resolved: number;
};
export type PullPreloaded = {
  options: PullOptions;
  remote: string;
  branch: string;
  strategy: PullStrategy;
  preview: PullPreview;
  autoEdit?: boolean;
};
type Strategy = PullStrategy;
type Options = PullOptions;
type Preview = PullPreview;
const parsePage = (raw: string) =>
  raw.trimEnd().split("\n").filter(Boolean).map(parse);
const cancel = (token: number) =>
  void invoke("pull_cancel", { token }).catch(() => {});
const recentKey = (repo: string, remote: string) =>
  "pull:" + JSON.stringify([repo, remote]);

export function PullDialog({
  repo,
  initial,
  preloaded,
  close,
  refresh,
  done,
}: {
  repo: string;
  initial?: { remote: string; name: string; cached?: string };
  preloaded?: PullPreloaded;
  close: () => void;
  refresh: () => Promise<void>;
  done: (
    current: string,
    message: string,
    focusTip: boolean,
    incoming: string[],
  ) => void;
}) {
  const cached = initial?.cached;
  const dialog = useRef<HTMLDialogElement>(null);
  const serial = useRef(0);
  const token = useRef<number | undefined>(undefined);
  const [options, setOptions] = useState<Options>();
  const [remote, setRemote] = useState("");
  const [branch, setBranch] = useState("");
  const [branches, setBranches] = useState<string[]>([]);
  const [query, setQuery] = useState("");
  const [strategy, setStrategy] = useState<Strategy>("merge");
  const [preview, setPreview] = useState<Preview>();
  const [commits, setCommits] = useState<Commit[]>([]);
  const [busy, setBusy] = useState("正在读取仓库配置…");
  const [error, setError] = useState("");
  const [paging, setPaging] = useState(false);
  const [applyError, setApplyError] = useState("");
  const [pageError, setPageError] = useState("");
  const [editing, setEditing] = useState(false);
  const [restore, setRestore] = useState(false);
  const [discard, setDiscard] = useState(false);
  const [finalView, setFinalView] = useState(false);
  const [focus, setFocus] = useState(true);
  const [writing, setWriting] = useState(false);
  const locked = useRef(false);

  function clearPreview() {
    if (token.current !== undefined) cancel(token.current);
    token.current = undefined;
    setPreview(undefined);
    setApplyError("");
    setError("");
    setPageError("");
    setPaging(false);
    setFinalView(false);
  }

  function receive(plan: Preview) {
    token.current = plan.token;
    setPreview(plan);
    setCommits(parsePage(plan.commits));
    setFinalView(plan.resolved > 0 && !!plan.result);
    setPaging(false);
    setPageError("");
  }

  async function inspect(
    opt: Options,
    name: string,
    source: string,
    mode: Strategy,
  ) {
    const id = ++serial.current;
    clearPreview();
    setBranch(source);
    setStrategy(mode);
    if (!source) {
      setBusy("");
      return;
    }
    setBusy(
      cached ? "正在预演本地跟踪版本的合并…" : "正在获取远程提交并预演拉取…",
    );
    try {
      const plan = await invoke<Preview>("pull_preview", {
        path: repo,
        request: {
          current: opt.current,
          head: opt.head,
          remote: name,
          branch: source,
          strategy: mode,
          cached,
        },
      });
      if (id !== serial.current) {
        cancel(plan.token);
        return;
      }
      receive(plan);
      localStorage.setItem(recentKey(repo, name), source);
    } catch (e) {
      if (id === serial.current) setError(String(e));
    } finally {
      if (id === serial.current) setBusy("");
    }
  }

  async function load(name?: string, chosen?: string, mode?: Strategy) {
    const id = ++serial.current;
    clearPreview();
    setBusy("正在获取远程分支…");
    setQuery("");
    setOptions(undefined);
    setBranches([]);
    setBranch("");
    try {
      const opt = await invoke<Options>("pull_options", { path: repo });
      if (id !== serial.current) return;
      setOptions(opt);
      if (name && !opt.remotes.includes(name))
        throw Error("所选远程已移除，请重新选择。");
      if (cached && initial) {
        setRemote(initial.remote);
        setBranches([initial.name]);
        await inspect(opt, initial.remote, initial.name, "merge");
        return;
      }
      const selected =
        name && opt.remotes.includes(name)
          ? name
          : opt.remote || opt.remotes[0] || "";
      setRemote(selected);
      setStrategy(mode ?? opt.strategy);
      if (!selected) throw Error("此仓库还没有配置远程仓库。");
      const list = await invoke<string[]>("pull_branches", {
        path: repo,
        remote: selected,
      });
      if (id !== serial.current) return;
      const recent = localStorage.getItem(recentKey(repo, selected));
      if (recent && list.includes(recent))
        list.unshift(...list.splice(list.indexOf(recent), 1));
      setBranches(list);
      if (!list.length) throw Error("该远程没有可拉取的分支。");
      const upstream = selected === opt.remote ? opt.branch : "";
      const source =
        chosen || upstream || (list.includes(opt.current) ? opt.current : "");
      if (source && !list.includes(source))
        throw Error(`远程分支 ${source} 已不存在，请重新选择。`);
      if (source) await inspect(opt, selected, source, mode ?? opt.strategy);
    } catch (e) {
      if (id === serial.current) setError(String(e));
    } finally {
      if (id === serial.current) setBusy("");
    }
  }

  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    if (preloaded) {
      setOptions(preloaded.options);
      setRemote(preloaded.remote);
      setBranch(preloaded.branch);
      setBranches([preloaded.branch]);
      setStrategy(preloaded.strategy);
      receive(preloaded.preview);
      setBusy("");
      if (preloaded.autoEdit && preloaded.preview.files.length > 0) {
        setEditing(true);
      }
    } else {
      void load(initial?.remote, initial?.name);
    }
    return () => {
      ++serial.current;
      if (token.current !== undefined) cancel(token.current);
      el.close();
    };
  }, [repo]);

  async function more() {
    if (!preview || paging) return;
    setPaging(true);
    setPageError("");
    try {
      const raw = await invoke<string>("pull_commits", {
        token: preview.token,
        skip: commits.length,
      });
      if (token.current === preview.token)
        setCommits((old) => [...old, ...parsePage(raw)]);
    } catch (e) {
      if (token.current === preview.token) setPageError(String(e));
    } finally {
      if (token.current === preview.token) setPaging(false);
    }
  }

  async function resume(resolutions: Resolution[]) {
    if (!preview) return;
    const next = await invoke<Preview>("pull_continue", {
      token: preview.token,
      resolutions,
    });
    receive(next);
    setEditing(false);
  }

  async function apply(undo: boolean) {
    if (!options || locked.current || (!undo && !preview?.result)) return;
    locked.current = true;
    setWriting(true);
    setRestore(false);
    setBusy(
      undo
        ? "正在恢复更新前的版本…"
        : cached
          ? "正在合并已获取的版本…"
          : "正在复核远程版本并更新当前分支…",
    );
    try {
      const message = undo
        ? await invoke<string>("pull_restore", {
            path: repo,
            current: options.current,
            head: options.head,
            before: options.restore,
          })
        : await invoke<string>("pull_apply", { token: preview!.token });
      done(
        options.current,
        message,
        focus,
        undo ? [] : parsePage(preview!.commits).map((c) => c.oid),
      );
    } catch (e) {
      if (undo) {
        clearPreview();
        setError(String(e) || "Git 操作失败，请检查仓库配置。");
      } else {
        setApplyError(String(e) || "请检查提交钩子和签名设置。");
      }
      await refresh();
    } finally {
      locked.current = false;
      setWriting(false);
      setBusy("");
    }
  }

  const source = remote + "/" + branch;
  const rebase = strategy === "rebase";
  const conflicted = !!preview?.files.length;
  const started = !!preview?.resolved;
  const disabled = !!busy || started;
  const filtered = branches.filter(
    (b) => b === branch || b.toLowerCase().includes(query.toLowerCase()),
  );
  const leave = () => {
    if (!writing && !editing && !restore && !discard)
      started ? setDiscard(true) : close();
  };
  const summary = !preview
    ? ""
    : !preview.incoming
      ? "本地已包含远程全部提交，无需拉取。"
      : preview.force_merge
        ? "按仓库 pull.ff=false 配置创建合并提交。"
        : !preview.local
          ? "可直接快进，保留已有提交。"
          : strategy === "ff"
            ? "分支已分叉，仅快进无法执行。请选择合并或变基。"
            : rebase
              ? preview.preserve_merges
                ? "变基会重建本地合并关系并改变提交 ID。"
                : "按线性历史重放本地提交，合并节点不保留，提交 ID 会改变。"
              : "保留两侧历史并生成合并提交。";

  return (
    <dialog
      ref={dialog}
      className="reviewDialog pullDialog"
      onCancel={(e) => {
        e.preventDefault();
        leave();
      }}
    >
      <div className="reviewDialogHead">
        <h3>
          <ArrowDownToLine size={16} />
          {cached ? "合并已获取的远程分支" : "拉取远程代码"}
          <i />
          {!cached && options?.restore && (
            <button
              disabled={writing || started}
              onClick={() => setRestore(true)}
            >
              <Undo2 />
              恢复上次远程更新
            </button>
          )}
          <button title="关闭" disabled={writing} onClick={leave}>
            <X />
          </button>
        </h3>
        {cached ? (
          <div className="reviewDialogMeta">
            仅合并本地跟踪记录 {cached.slice(0, 8)}，不会获取远程更新。
          </div>
        ) : (
          <div className="pullControls">
            <label>
              远程仓库
              <select
                aria-label="远程仓库"
                disabled={disabled}
                value={remote}
                onChange={(e) => void load(e.target.value, undefined, strategy)}
              >
                {options?.remotes.map((r) => (
                  <option key={r}>{r}</option>
                ))}
              </select>
            </label>
            <label>
              搜索分支
              <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
                type="search"
                placeholder="输入分支名"
                disabled={disabled}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <label>
              远程分支
              <select
                aria-label="远程分支"
                value={branch}
                disabled={disabled || !options}
                onChange={(e) =>
                  void inspect(options!, remote, e.target.value, strategy)
                }
              >
                <option disabled value="">
                  选择远程分支
                </option>
                {filtered.map((b) => (
                  <option key={b} value={b}>
                    {b}
                    {localStorage.getItem(recentKey(repo, remote)) === b
                      ? " · 最近"
                      : ""}
                  </option>
                ))}
              </select>
            </label>
            <label>
              拉取策略
              <select
                aria-label="拉取策略"
                value={strategy}
                disabled={disabled || !options}
                onChange={(e) =>
                  void inspect(
                    options!,
                    remote,
                    branch,
                    e.target.value as Strategy,
                  )
                }
              >
                <option value="merge">自动合并 Merge</option>
                <option value="rebase">变基 Rebase</option>
                <option value="ff">仅快进 FF-only</option>
              </select>
            </label>
            <button
              title="重新获取并预览"
              disabled={disabled}
              onClick={() => void load(remote, branch, strategy)}
            >
              <RefreshCw />
            </button>
          </div>
        )}
        {options && (
          <div className="reviewDialogMeta pullDirection">
            <strong>{branch ? source : "待选择"}</strong>
            <ArrowRight size={14} />
            <strong>{options.current} · 当前</strong>
            {preview && (
              <>
                <small className="badge behind">
                  ↓ 远程新增 {preview.incoming}
                </small>
                <small className="badge ahead">
                  ↑ 本地独有 {preview.local}
                </small>
              </>
            )}
          </div>
        )}
        {preview && !busy && (
          <div className="pullSummary">
            <span>{summary}</span>
            {conflicted && (
              <span className="reviewAlert">
                {rebase
                  ? `正在重放 ${preview.conflict_commit.slice(0, 8)} · `
                  : ""}
                {preview.files.length} 个冲突文件
              </span>
            )}
            {started && <span>已处理 {preview.resolved} 轮</span>}
            {preview.result && preview.local > 0 && (
              <div className="pullTabs">
                <button
                  className={!finalView ? "chosen" : ""}
                  onClick={() => setFinalView(false)}
                >
                  远程改动
                </button>
                <button
                  className={finalView ? "chosen" : ""}
                  onClick={() => setFinalView(true)}
                >
                  最终变化
                </button>
              </div>
            )}
          </div>
        )}
      </div>
      {busy ? (
        <div className="conflictEmpty">
          <Loader2 className="spin" />
          {busy}
        </div>
      ) : error ? (
        <div className="pullNotice">
          <strong role="alert">
            {cached ? "无法合并跟踪记录" : "暂时无法拉取"}
          </strong>
          <pre>{error}</pre>
          {!cached && (
            <button onClick={() => void load(remote, branch, strategy)}>
              重新获取并预览
            </button>
          )}
        </div>
      ) : preview && preview.incoming > 0 && options ? (
        <ReviewPreview
          key={preview.token + "-" + finalView}
          repo={repo}
          commits={commits}
          summaryLabel={finalView ? "更新后相对当前版本" : "远程引入的改动"}
          summaryBase={finalView ? options.head : preview.base}
          summaryTip={finalView ? preview.result! : preview.tip}
          pull={{
            total: preview.incoming,
            more,
            loading: paging,
            conflicts: preview.files.map((f) => f.path),
          }}
        />
      ) : (
        <div className="conflictEmpty">
          {preview
            ? "当前分支已是最新版本"
            : "请选择要拉取的远程分支，不会修改跟踪关系。"}
        </div>
      )}
      {applyError && !busy && (
        <div className="pullFailure reviewAlert" role="alert">
          操作失败，已保留预览。可再次确认，版本变化时请关闭后重新预览。
          {applyError}
        </div>
      )}
      {pageError && (
        <div role="alert" className="reviewAlert">
          {pageError}
        </div>
      )}
      <div className="conflictFooter">
        <label className="groupCheck">
          <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
            type="checkbox"
            checked={focus}
            disabled={writing}
            onChange={(e) => setFocus(e.target.checked)}
          />
          完成后定位最新提交
        </label>
        <i />
        <button disabled={writing} onClick={leave}>
          {started || conflicted ? (rebase ? "终止变基" : "取消合并") : "取消"}
        </button>
        {conflicted ? (
          <button
            className="primary"
            disabled={!!busy}
            onClick={() => setEditing(true)}
          >
            解决冲突
          </button>
        ) : (
          <button
            className="primary"
            disabled={!!busy || !preview?.result}
            onClick={() => void apply(false)}
          >
            {cached && options ? mergeLabel(source, options.current) : "确认拉取"}
          </button>
        )}
      </div>
      {editing && preview && options && (
        <ConflictMerge
          request={{
            path: repo,
            from: preview.tip,
            to: options.head,
            source: rebase
              ? "本地提交 " + preview.conflict_commit.slice(0, 8)
              : source,
            target: rebase ? "远程及已重放结果" : options.current,
          }}
          pull={{
            files: preview.files,
            resume,
            title: rebase
              ? `变基 · 正在重放本地提交 ${preview.conflict_commit.slice(0, 8)}`
              : `合并 ${source} 到 ${options.current}`,
          }}
          close={() => setEditing(false)}
          done={() => {}}
          refresh={refresh}
        />
      )}
      {discard && (
        <Modal
          title="放弃本次冲突处理结果？"
          close={() => setDiscard(false)}
          busy={false}
        >
          <p>当前分支尚未改变。终止后需要重新处理已解决的冲突。</p>
          <div className="mergeActions">
            <button onClick={() => setDiscard(false)}>继续处理</button>
            <button className="danger" onClick={close}>
              确认终止
            </button>
          </div>
        </Modal>
      )}
      {restore && options?.restore && (
        <Modal
          title="恢复到上次远程更新前"
          close={() => setRestore(false)}
          busy={writing}
        >
          <p>
            将本地 {options.current} 从 {options.head.slice(0, 8)} 恢复到{" "}
            {options.restore.slice(0, 8)}
            ，撤回上次远程更新造成的本地文件和历史变化。远程不受影响。
          </p>
          <div className="mergeActions">
            <button onClick={() => setRestore(false)}>取消</button>
            <button
              className="danger"
              disabled={!!busy}
              onClick={() => void apply(true)}
            >
              确认恢复
            </button>
          </div>
        </Modal>
      )}
    </dialog>
  );
}
