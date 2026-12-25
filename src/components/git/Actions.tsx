import { invalidBranch } from "../../lib/workModel";
import { repositoryName, searchRepositories } from "../../lib/repositorySearch";
import { useEffect, useState, useRef, type ReactNode } from "react";
import { invoke } from "../../lib/gitInvoke";
import {
  FolderOpen,
  Plus,
  FolderPlus,
  FolderSearch,
  Search,
  Cloud,
  Download,
  Check,
  GitBranch,
  X,
  ChevronDown,
  Box,
  ArrowRight,
  Undo2,
  Cherry,
  History,
  Loader2,
} from "lucide-react";
import type { Branch, Commit } from "../../lib/data";
import type { ConflictRequest } from "./ConflictMerge";

type Props = {
  repo: string;
  rows: Branch[];
  close: () => void;
  refresh: (name?: string, message?: string) => Promise<void>;
};
export type Edit = {
  branch: Branch;
  base?: Commit;
  op: "create" | "rename" | "switch" | "delete";
};
export type Change = {
  source: Branch;
  commit: Commit;
  target: Branch;
  action: "pick" | "revert" | "restore";
};
type Plan = { current: string; kind: string; files: string };

export function Modal({
  children,
  title,
  close,
  busy,
}: {
  children: ReactNode;
  title: string;
  close: () => void;
  busy: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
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
        <GitBranch />
        {title}
        <i />
        <button title="关闭" disabled={busy} onClick={close}>
          <X />
        </button>
      </h3>
      {children}
    </dialog>
  );
}
export function OperationError({ message, detail, retry }: {
  message: string;
  detail: string;
  retry?: () => void;
}) {
  return (
    <section className="operationError">
      <p role="alert">{message}</p>
      <details><summary>查看详情</summary><pre>{detail}</pre></details>
      {retry && <button onClick={retry}>重新预览</button>}
    </section>
  );
}

const demoNote = <p>请先从左上角打开本地 Git 仓库后执行操作。</p>;
const labels = {
  create: "创建分支",
  rename: "重命名",
  switch: "切换分支",
  delete: "删除分支",
};
export function BranchDialog({
  repo,
  rows,
  edit,
  close,
  refresh,
}: Props & { edit: Edit }) {
  const { branch, base, op } = edit;
  const [name, set] = useState(op === "rename" ? branch.name : ""),
    [force, setForce] = useState(false),
    [busy, working] = useState(false),
    [error, fail] = useState("");
  const needsName = op === "create" || op === "rename";
  const validation = !needsName || !name ? "" : invalidBranch(name)
    ? "分支名无效，请使用如 feat/login 的名称。"
    : rows.some(row => row.name === name) ? "分支名已存在。" : "";
  const start = base ?? branch;
  const dirtyError =
    op === "switch" &&
    !!error &&
    /未提交|工作区|更改|uncommitted|local changes|clean|stash/i.test(error);
  const worktreeError =
    op === "delete" &&
    !!error &&
    /worktree|工作树/i.test(error);
  async function apply(stashFirst = false, removeWorktree = false) {
    if (busy) return;
    working(true);
    fail("");
    try {
      if (stashFirst) {
        await invoke("quick_stash", {
          path: repo,
          message: `切换至 ${branch.name} 前自动储藏`,
        });
      }
      const effectiveOp =
        op === "delete"
          ? removeWorktree
            ? force
              ? "forcedeletewithworktree"
              : "deletewithworktree"
            : force
              ? "forcedelete"
              : "delete"
          : op;
      await invoke("edit_branch", {
        path: repo,
        op: effectiveOp,
        name: branch.name,
        oid: branch.oid,
        new: name,
        base: start.oid,
      });
      close();
      void refresh(
        needsName
          ? name
          : op === "switch"
            ? branch.name
            : rows.find((b) => b.head)?.name,
        stashFirst
          ? `已自动储藏修改并切换到 ${branch.name}，请到「工作区 → 恢复」自行恢复文件`
          : removeWorktree
            ? `已移除占用工作树并删除分支 ${branch.name}`
            : labels[op] + "成功",
      );
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  return (
    <Modal title={`${labels[op]} · ${branch.name}`} close={close} busy={busy}>
      <p>
        {op === "create"
          ? "从 " +
            branch.name +
            " 的 " +
            start.oid.slice(0, 8) +
            " 创建本地分支，工作区保持不变。"
          : op === "rename"
            ? "修改本地分支名称，远程分支保持不变。"
            : op === "delete"
              ? "删除本地分支 " +
                branch.name +
                "（" +
                branch.oid.slice(0, 8) +
                "）。默认仅删除已合入当前分支的分支。"
              : "切换工作区到 " +
                branch.name +
                "（" +
                branch.oid.slice(0, 8) +
                "）。"}
      </p>
      {needsName && (
        <label>
          <GitBranch />
          <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
            autoFocus
            placeholder="新分支名，例如 feat/login"
            disabled={busy}
            value={name}
            onChange={(e) => { set(e.target.value); fail(""); }}
          />
        </label>
      )}
      {op === "delete" && (
        <label className="groupCheck">
          <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
            type="checkbox"
            disabled={busy}
            checked={force}
            onChange={(e) => setForce(e.target.checked)}
          />
          <span>强制删除（忽略未合入当前分支的提交，等价于 git branch -D）</span>
        </label>
      )}
      {!repo && demoNote}
      {(validation || error) && <p role="alert">{validation || error}</p>}
      {dirtyError && (
        <p className="stashReminder">
          提示：点击「储藏并切换」将自动储藏当前未提交的修改并切换分支。切换完成后，请自行前往「工作区 → 恢复」恢复文件。
        </p>
      )}
      {worktreeError && (
        <p className="stashReminder">
          提示：点击「移除 Worktree 并删除分支」将先移除该独立工作树目录（或清理失效记录）以解除占用，再删除本地分支 {branch.name}。如该目录内有未提交修改，请勾选上方「强制删除」。
        </p>
      )}
      <div className="mergeActions">
        <button onClick={close} disabled={busy}>
          取消
        </button>
        {dirtyError ? (
          <button
            className="primary"
            disabled={!repo || busy}
            onClick={() => void apply(true, false)}
          >
            {busy ? "执行中…" : "储藏并切换"}
          </button>
        ) : worktreeError ? (
          <button
            className="danger"
            disabled={!repo || busy}
            onClick={() => void apply(false, true)}
          >
            {busy ? "执行中…" : "移除 Worktree 并删除分支"}
          </button>
        ) : (
          <button
            className={op === "delete" ? "danger" : "primary"}
            disabled={
              !repo ||
              busy ||
              (needsName && (!name.trim() || !!validation)) ||
              (branch.head && (op === "switch" || op === "delete"))
            }
            onClick={() => void apply(false, false)}
          >
            {busy
              ? "执行中…"
              : op === "delete" && force
                ? "确认强制删除"
                : "确认" + labels[op]}
          </button>
        )}
      </div>
    </Modal>
  );
}
const verbs = { pick: "挑选提交", revert: "撤销提交", restore: "恢复整个分支到此版本" };
export function ChangeDialog({
  repo,
  rows,
  change,
  close,
  refresh,
  resolveConflict,
}: Props & {
  change: Change;
  resolveConflict: (req: ConflictRequest) => void;
}) {
  const { source, commit } = change;
  const [target, choose] = useState(change.target),
    [action, mode] = useState(change.action);
  const [busy, working] = useState(false),
    [error, fail] = useState(""),
    [plan, set] = useState<Plan>();
  const [attempt, retry] = useState(0);
  const args = {
    request: {
      path: repo,
      source: source.name,
      from: source.oid,
      target: target.name,
      to: target.oid,
    },
    id: commit.oid,
    action,
  };
  useEffect(() => {
    let live = true;
    if (repo)
      invoke<Plan>("preview_change", args)
        .then((p) => {
          if (live) set(p);
        })
        .catch((e) => {
          if (live) fail(String(e));
        });
    return () => {
      live = false;
    };
  }, [target, action, attempt]);
  async function apply() {
    if (!plan || busy || plan.kind !== action) return;
    working(true);
    fail("");
    try {
      await invoke("apply_change", { ...args, plan });
      close();
      void refresh(
        target.name,
        verbs[action] + "成功 · " + target.name + " · 未推送",
      );
    } catch (e) {
      fail(String(e));
      set(undefined);
      void refresh(target.name);
    } finally {
      working(false);
    }
  }
  const conflict = plan?.kind === "conflict";
  return (
    <Modal title={verbs[action] + "预览"} close={close} busy={busy}>
      <div className="actionTabs">
        {(Object.keys(verbs) as Change["action"][]).map((key) => (
          <button
            key={key}
            disabled={busy}
            className={action === key ? "chosen" : ""}
            onClick={() => {
              if (action !== key) {
                mode(key);
                set(undefined);
                fail("");
              }
            }}
          >
            {key === "pick" ? (
              <Cherry />
            ) : key === "revert" ? (
              <Undo2 />
            ) : (
              <History />
            )}
            {verbs[key]}
          </button>
        ))}
      </div>
      <div className="direction">
        <div>
          所选提交<strong>{commit.title}</strong>
          <code>
            {commit.oid.slice(0, 8)} · {source.name}
          </code>
        </div>
        <ArrowRight />
        <div>
          目标分支
          <select
            aria-label="目标分支"
            disabled={busy}
            value={target.name}
            onChange={(e) => {
              choose(rows.find((r) => r.name === e.target.value)!);
              set(undefined);
              fail("");
            }}
          >
            {rows.map((r) => (
              <option key={r.name} value={r.name}>
                {r.name}
              </option>
            ))}
          </select>
          <code>{target.oid.slice(0, 8)}</code>
        </div>
      </div>
      <p>
        {action === "restore"
          ? "将目标分支所有受 Git 跟踪的文件恢复到这个版本，后续改动将从文件中移除。保留历史并新增一次提交。"
          : (action === "pick"
              ? "只将这一次提交的改动应用到目标分支，生成新提交。"
              : "创建反向提交，撤销所选提交带来的改动，保留历史。") +
            (commit.parents.includes(" ")
              ? " 合并提交按第一个父提交计算差异。"
              : "")}
      </p>
      {!repo ? (
        demoNote
      ) : error ? (
        <OperationError message={verbs[action] + "未完成，请检查分支和工作区。"}
          detail={error} retry={() => { fail(""); retry(n => n + 1); }} />
      ) : !plan ? (
        <p>正在检查文件变化…</p>
      ) : plan.kind === "same" ? (
        <p>
          {action === "pick"
            ? `目标分支 ${target.name} 已包含此次提交的全部代码改动，无需重复挑选。`
            : "没有需要应用的改动。"}
        </p>
      ) : (
        <>
          {conflict ? (
            <p role="alert">预计以下文件有冲突，操作已阻止。</p>
          ) : (
            <p>执行后停留在 {target.name}，不会推送远程。</p>
          )}
          <pre>{plan.files}</pre>
        </>
      )}
      <div className="mergeActions">
        <button disabled={busy} onClick={close}>
          取消
        </button>
        {conflict ? (
          <button
            className="primary"
            onClick={() => {
              close();
              resolveConflict({
                ...args.request,
                id: commit.oid,
                action,
              });
            }}
          >
            打开三栏冲突对比解决
          </button>
        ) : (
          <button
            className={action === "pick" ? "primary" : "danger"}
            disabled={busy || !repo || !!error || plan?.kind !== action}
            onClick={apply}
          >
            {busy ? (
              <>
                <Loader2 size={14} className="spin" />
                正在执行…
              </>
            ) : (
              "确认" + verbs[action]
            )}
          </button>
        )}
      </div>
    </Modal>
  );
}
const avatarPalette = [
  "#7c6af7",
  "#389afc",
  "#20bc93",
  "#f49b46",
  "#df77bc",
  "#e56b6f",
  "#2ec4b6",
  "#7cb518",
];

export function ProjectAvatar({ name }: { name: string }) {
  const trimmed = name.replace(/\s+/g, "");
  const ch = trimmed ? Array.from(trimmed)[0].toUpperCase() : "G";
  let hash = 0;
  for (let i = 0; i < trimmed.length; i++) {
    hash = (hash * 31 + trimmed.charCodeAt(i)) >>> 0;
  }
  const bg = avatarPalette[hash % avatarPalette.length];
  return (
    <span className="projAvatar" style={{ background: bg }}>
      {ch}
    </span>
  );
}

export function Projects({
  repo,
  recent,
  saved,
  scan,
  removeSaved,
  load,
  choose,
  create,
  clone,
  manageRemotes,
  forget,
  busy,
}: {
  repo: string;
  recent: string[];
  saved: string[];
  scan: () => void;
  removeSaved: (p: string) => void;
  load: (p: string) => void;
  choose: () => void;
  create: () => void;
  clone: () => void;
  manageRemotes: () => void;
  forget: (p: string) => void;
  busy: boolean;
}) {
  const [query, search] = useState("");
  const [visible, toggle] = useState<false | "projects" | "add" | "search">(
      false,
    ),
    ref = useRef<HTMLDivElement>(null);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const searching =
    visible === "search" || (visible === "projects" && !!query.trim());
  const matches = searching
    ? searchRepositories([...new Set([...recent, ...saved])], query, (p) => p)
    : [];
  function startSearch() {
    search("");
    setActive(0);
    toggle("search");
    input.current?.focus();
  }
  useEffect(() => {
    if (searching)
      ref.current
        ?.querySelector(".repoMatch.chosen")
        ?.scrollIntoView({ block: "nearest" });
  }, [active, searching, query]);
  useEffect(() => {
    function outside(e: PointerEvent) {
      if (!ref.current?.contains(e.target as Node)) toggle(false);
    }
    function escape(e: KeyboardEvent) {
      if (e.isComposing) return;
      if (e.key === "Escape") toggle(false);
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !busy &&
        !document.querySelector("dialog[open]") &&
        !e.shiftKey &&
        !e.altKey
      ) {
        e.preventDefault();
        startSearch();
      }
    }
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [busy]);
  const name = repositoryName;
  function group(title: string, matches: string[], stored: boolean) {
    return (
      <>
        <h4>
          {title} · {matches.length}
        </h4>
        {matches.length ? (
          matches.map((p) => (
            <div className="projectItem" key={p}>
              <button
                title={p}
                onClick={() => {
                  toggle(false);
                  load(p);
                }}
              >
                <ProjectAvatar name={name(p)} />
                <span>
                  {name(p)}
                  <small>{p}</small>
                </span>
                {p === repo && <Check />}
              </button>
              <button
                title={stored ? "从已添加仓库移除" : "从最近项目移除"}
                onClick={() => (stored ? removeSaved(p) : forget(p))}
              >
                <X size={14} />
              </button>
            </div>
          ))
        ) : (
          <p className="emptyDiff">暂无最近打开的仓库</p>
        )}
      </>
    );
  }
  return (
    <div ref={ref} className="projects">
      <button
        disabled={busy}
        className="repo"
        title={repo || "打开或切换本地仓库"}
        aria-expanded={visible === "projects" || visible === "search"}
        onClick={() => {
          search("");
          setActive(0);
          toggle(visible && visible !== "add" ? false : "projects");
        }}
      >
        {repo ? <ProjectAvatar name={name(repo)} /> : <Box />}
        <span>{repo ? name(repo) : "选择仓库"}</span>
        <ChevronDown size={14} />
      </button>
      <button
        className="addRepo"
        title="新增仓库"
        aria-label="新增仓库"
        aria-expanded={visible === "add"}
        disabled={busy}
        onClick={() => toggle(visible === "add" ? false : "add")}
      >
        <Plus size={17} />
      </button>
      {visible && (
        <div className={visible === "add" ? "picker addPicker" : "picker"}>
          {visible !== "add" && (
            <div className="repoSearchBar">
              <Search size={15} />
              <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
                type="search"
                autoFocus
                ref={input}
                aria-label="搜索仓库名"
                placeholder="模糊搜索仓库名"
                value={query}
                onChange={(e) => {
                  search(e.target.value);
                  setActive(0);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || !matches.length) return;
                  if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                    e.preventDefault();
                    setActive(
                      (active +
                        (e.key === "ArrowDown" ? 1 : -1) +
                        matches.length) %
                        matches.length,
                    );
                  } else if (e.key === "Enter" && matches[active]) {
                    e.preventDefault();
                    toggle(false);
                    load(matches[active]);
                  }
                }}
              />
              <small>⌘ / Ctrl K</small>
            </div>
          )}
          {searching ? (
            <>
              <h4>
                {query.trim() ? "匹配仓库" : "全部仓库"} · {matches.length}
              </h4>
              {matches.map((p, i) => (
                <div
                  key={p}
                  className={
                    "projectItem repoMatch" + (active === i ? " chosen" : "")
                  }
                >
                  <button
                    title={p}
                    onClick={() => {
                      toggle(false);
                      load(p);
                    }}
                  >
                    <ProjectAvatar name={name(p)} />
                    <span>
                      {name(p)}
                      <small>{p}</small>
                    </span>
                    {p === repo && <Check />}
                  </button>
                </div>
              ))}
              {!matches.length && (
                <p className="emptyDiff">
                  {query.trim()
                    ? "没有匹配的仓库"
                    : "暂无仓库，请先打开或扫描本地仓库"}
                </p>
              )}
            </>
          ) : visible === "projects" ? (
            <>
              {group("最近项目", recent, false)}
              {!!saved.length && group("已添加仓库", saved, true)}
            </>
          ) : (
            <>
              <button
                onClick={() => {
                  toggle(false);
                  choose();
                }}
              >
                <FolderOpen />
                打开本地仓库
              </button>
              <button
                onClick={() => {
                  toggle(false);
                  create();
                }}
              >
                <FolderPlus />
                创建新仓库
              </button>
              <button
                onClick={() => {
                  toggle(false);
                  clone();
                }}
              >
                <Download />
                克隆远程仓库
              </button>
              <button
                onClick={() => {
                  toggle(false);
                  scan();
                }}
              >
                <FolderSearch />
                扫描本地仓库
              </button>
              {repo && (
                <button
                  onClick={() => {
                    toggle(false);
                    manageRemotes();
                  }}
                >
                  <Cloud />
                  管理远程仓库
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

type Snapshot = { branch: string; head: string; tree: string; files: string };
export function Work({ repo, close, refresh }: Omit<Props, "rows">) {
  const [state, set] = useState<Snapshot>(),
    [busy, working] = useState(false),
    [error, fail] = useState(""),
    [message, text] = useState("");
  async function read() {
    working(true);
    fail("");
    try {
      set(await invoke<Snapshot>("work_status", { path: repo }));
    } catch (e) {
      fail(String(e));
      set(undefined);
    } finally {
      working(false);
    }
  }
  useEffect(() => {
    if (repo) read();
  }, []);
  async function run(op: "stage" | "unstage" | "commit", value: string) {
    if (!state || busy) return;
    working(true);
    fail("");
    try {
      await invoke("edit_work", { path: repo, expected: state, op, value });
      if (op === "commit") {
        close();
        void refresh(state.branch, "本地提交成功 · 未推送");
      } else await read();
    } catch (e) {
      fail(String(e));
    } finally {
      working(false);
    }
  }
  const entries = (state?.files || "").split("\0").filter(Boolean);
  const staged = entries.filter((s) => ![" ", "?"].includes(s[0]));
  const pending = entries.filter((s) => s[1] !== " ");
  function files(items: string[], saved: boolean) {
    return (
      <>
        <h4>
          {saved ? "已暂存" : "未暂存"} · {items.length}
        </h4>
        {items.map((row) => (
          <div className="fileRow" key={row}>
            <code>{row[saved ? 0 : 1]}</code>
            <span>{row.slice(3)}</span>
            <button
              disabled={busy}
              onClick={() => run(saved ? "unstage" : "stage", row.slice(3))}
            >
              {saved ? "取消暂存" : "暂存"}
            </button>
          </div>
        ))}
      </>
    );
  }
  return (
    <Modal
      title={"工作区" + (state ? " · " + state.branch : "")}
      close={close}
      busy={busy}
    >
      {!repo
        ? demoNote
        : state && (
            <>
              {entries.length ? (
                <div className="fileList">
                  {files(pending, false)}
                  {files(staged, true)}
                </div>
              ) : (
                <p>工作区干净，没有待提交的更改。</p>
              )}
              <label>
                <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  disabled={busy}
                  placeholder="填写提交信息"
                  value={message}
                  onChange={(e) => text(e.target.value)}
                />
              </label>
            </>
          )}
      {error && <p role="alert">{error}</p>}
      {repo && (
        <div className="mergeActions">
          <button disabled={busy} onClick={read}>
            刷新变更
          </button>
          <button
            disabled={busy || !message.trim() || !staged.length || !!error}
            className="primary"
            onClick={() => run("commit", message)}
          >
            提交已暂存的 {staged.length} 项
          </button>
        </div>
      )}
    </Modal>
  );
}
