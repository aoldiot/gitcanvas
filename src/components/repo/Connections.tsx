import { invalidBranch } from "../../lib/workModel";
import { useEffect, useState } from "react";
import { invoke } from "../../lib/gitInvoke";
import { open } from "@tauri-apps/plugin-dialog";
import { Cloud, FolderOpen, Loader2, Plus, RefreshCw } from "lucide-react";
import { Modal } from "../git/Actions";

const probe = (url: string) =>
  invoke<string[]>("probe_repository", { url: url.trim() });
const urlHint = "HTTPS、SSH 或本地绝对路径";
function Notice({
  busy,
  error,
  info,
}: {
  busy: string;
  error: string;
  info?: string;
}) {
  if (busy)
    return (
      <p className="connectionNotice">
        <Loader2 className="spin" />
        {busy}
      </p>
    );
  if (error) return <pre role="alert">{error}</pre>;
  return info ? <p className="connectionNotice">{info}</p> : null;
}

export function CreateDialog({
  close,
  opened,
}: {
  close: () => void;
  opened: (path: string) => void;
}) {
  const [parent, setParent] = useState("");
  const [folder, setFolder] = useState("");
  const [branch, setBranch] = useState("main");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const project = {
    parent,
    folder: folder.trim(),
    branch: branch.trim(),
    name: name.trim(),
    email: email.trim(),
  };
  async function run(choose: boolean) {
    if (busy) return;
    setError("");
    setBusy(choose ? "请选择保存目录…" : "正在创建仓库并提交 README.md…");
    try {
      if (choose) {
        const path = await open({
          directory: true,
          multiple: false,
          title: "选择项目保存目录",
        });
        if (path) setParent(path);
      } else {
        opened(await invoke<string>("create_repository", { project }));
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }
  return (
    <Modal title="创建新仓库" busy={!!busy} close={close}>
      <form
        className="connectionForm"
        onSubmit={(e) => {
          e.preventDefault();
          void run(false);
        }}
      >
        <label>
          仓库名称
          <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
            autoFocus
            required
            placeholder="新建文件夹名称"
            disabled={!!busy}
            value={folder}
            onChange={(e) => setFolder(e.target.value)}
          />
        </label>
        <label>
          保存目录
          <div>
            <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
              required
              placeholder="选择或输入本地父目录"
              disabled={!!busy}
              value={parent}
              onChange={(e) => setParent(e.target.value)}
            />
            <button type="button" disabled={!!busy} onClick={() => run(true)}>
              <FolderOpen />
              浏览
            </button>
          </div>
        </label>
        <label>
          初始分支
          <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
            required
            disabled={!!busy}
            value={branch}
            onChange={(e) => {setError("");setBranch(e.target.value);}}
          />
        </label>
        <details>
          <summary>首次提交身份（默认使用本机 Git 配置）</summary>
          <label>
            姓名
            <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
              disabled={!!busy}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <label>
            邮箱
            <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
              type="email"
              disabled={!!busy}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </label>
        </details>
        <p>
          {parent && project.folder && (
            <>
              将新建 {parent.replace(/\/+$/, "")}/{project.folder}
              <br />
            </>
          )}
          自动提交 README.md，仅在本地创建。
        </p>
        <Notice busy={busy} error={branch && invalidBranch(branch) ? "分支名无效" : error} />
        <div className="mergeActions">
          <button type="button" disabled={!!busy} onClick={close}>
            取消
          </button>
          <button
            type="submit"
            className="primary"
            disabled={
              !!busy || !parent.trim() || !project.folder || invalidBranch(branch)
            }
          >
            创建并打开
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function CloneDialog({
  close,
  opened,
}: {
  close: () => void;
  opened: (path: string) => void;
}) {
  const [url, setUrl] = useState(""),
    [parent, setParent] = useState(""),
    [folder, setFolder] = useState("");
  const [branches, setBranches] = useState<string[]>(),
    [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(""),
    [error, setError] = useState(""),
    [empty, setEmpty] = useState("");
  const folderName =
    folder.trim() ||
    url
      .trim()
      .replace(/\/+$/, "")
      .split(/[/:]/)
      .pop()
      ?.replace(/\.git$/i, "") ||
    "";
  async function run(action: "probe" | "choose" | "clone") {
    if (busy) return;
    setError("");
    setBusy(
      {
        probe: "正在检查连接及分支…",
        choose: "请选择保存目录…",
        clone: "正在克隆，请等待下载和检出完成…",
      }[action],
    );
    try {
      if (action === "choose") {
        const path = await open({
          directory: true,
          multiple: false,
          title: "选择项目保存目录",
        });
        if (path) setParent(path);
      } else if (action === "probe") {
        setBranches(undefined);
        setBranch("");
        setBranches(await probe(url));
      } else {
        const result = await invoke<{ path: string; opened: boolean }>(
          "clone_repository",
          {
            url: url.trim(),
            parent: parent.trim(),
            folder: folderName,
            branch,
          },
        );
        if (result.opened) opened(result.path);
        else setEmpty(result.path);
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }
  return (
    <Modal title="克隆远程仓库" busy={!!busy} close={close}>
      {empty ? (
        <>
          <p>
            已克隆到 {empty}
            。仓库没有可检出的本地分支，请在创建首次提交或指定有效分支后打开。
          </p>
          <button onClick={close}>完成</button>
        </>
      ) : (
        <div className="connectionForm">
          <label>
            仓库地址
            <div>
              <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
                autoFocus
                placeholder={urlHint}
                disabled={!!busy}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setBranches(undefined);
                  setBranch("");
                  setError("");
                }}
              />
              <button
                disabled={!!busy || !url.trim()}
                onClick={() => run("probe")}
              >
                检查连接
              </button>
            </div>
          </label>
          <label>
            检出分支
            <select
              value={branch}
              disabled={!!busy || !branches?.length}
              onChange={(e) => setBranch(e.target.value)}
            >
              <option value="">
                默认分支
                {branches
                  ? ` · 已找到 ${branches.length} 个分支`
                  : " · 检查连接后可选择"}
              </option>
              {branches?.map((b) => (
                <option key={b}>{b}</option>
              ))}
            </select>
          </label>
          <label>
            保存目录
            <div>
              <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
                placeholder="选择或输入本地父目录"
                value={parent}
                disabled={!!busy}
                onChange={(e) => setParent(e.target.value)}
              />
              <button
                title="选择保存目录"
                disabled={!!busy}
                onClick={() => run("choose")}
              >
                <FolderOpen />
                浏览
              </button>
            </div>
          </label>
          <label>
            新建文件夹
            <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
              placeholder={folderName || "默认使用仓库名称"}
              value={folder}
              disabled={!!busy}
              onChange={(e) => setFolder(e.target.value)}
            />
          </label>
          <p>
            {parent && folderName
              ? `将保存到 ${parent.replace(/\/+$/, "")}/${folderName}`
              : "仅克隆可信仓库，登录时使用本机 Git 凭据或 SSH 密钥。"}
          </p>
          <Notice busy={busy} error={error} />
          <div className="mergeActions">
            <button disabled={!!busy} onClick={close}>
              取消
            </button>
            <button
              className="primary"
              disabled={!!busy || !url.trim() || !parent.trim() || !folderName}
              onClick={() => run("clone")}
            >
              克隆并打开
            </button>
          </div>
        </div>
      )}
    </Modal>
  );
}

type Connection = {
  name: string;
  url: string;
  push: string;
  separate_push: boolean;
  version: string;
  multiple: boolean;
};
const titles = {
  add: "添加远程",
  url: "修改获取地址",
  push: "设置推送地址",
  rename: "重命名",
  remove: "移除远程",
};
type Edit = keyof typeof titles;
export function ConnectionDialog({
  repo,
  close,
  refresh,
  fetchRemote,
}: {
  repo: string;
  close: () => void;
  refresh: () => Promise<void>;
  fetchRemote: (name: string) => Promise<void>;
}) {
  const [list, setList] = useState<Connection[]>([]);
  const [selected, setSelected] = useState(""),
    [op, setOp] = useState<Edit>();
  const [name, setName] = useState(""),
    [value, setValue] = useState("");
  const [busy, setBusy] = useState("正在读取远程配置…"),
    [error, setError] = useState(""),
    [info, setInfo] = useState("");
  const current = list.find((row) => row.name === selected);
  async function load(prefer = "") {
    setBusy("正在读取远程配置…");
    setError("");
    try {
      const rows = await invoke<Connection[]>("list_connections", {
        path: repo,
      });
      setList(rows);
      setSelected(
        rows.find((r) => r.name === prefer)?.name || rows[0]?.name || "",
      );
      setOp(rows.length ? undefined : "add");
      setName(rows.length ? "" : "origin");
      setValue("");
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }
  useEffect(() => {
    void load();
  }, [repo]);
  function edit(next?: Edit) {
    setOp(next);
    setName(next === "add" ? "" : selected);
    setError("");
    setInfo("");
    setValue(
      next === "url"
        ? current?.url || ""
        : next === "push"
          ? current?.push || ""
          : next === "rename"
            ? selected
            : "",
    );
  }
  async function test(url: string) {
    setBusy("正在验证读取权限…");
    setError("");
    setInfo("");
    try {
      const refs = await probe(url);
      setInfo(`连接成功，找到 ${refs.length} 个分支。未测试写入权限。`);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }
  async function save() {
    if (!op || busy) return;
    setError("");
    setInfo("");
    setBusy("正在保存…");
    try {
      await invoke("edit_connection", {
        path: repo,
        change: {
          op,
          name: name.trim(),
          value: value.trim(),
          version: current?.version || "",
        },
      });
      setInfo(
        op === "remove"
          ? "已移除本地远程配置。"
          : "已保存。可点击「获取分支」更新跟踪记录。",
      );
      await refresh();
      await load(op === "rename" ? value.trim() : name.trim());
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy("");
    }
  }
  const isUrl = op === "add" || op === "url" || op === "push";
  return (
    <Modal title="管理远程仓库" busy={!!busy} close={close}>
      <div className="connectionForm">
        {!op && (
          <>
            <div className="connectionBar">
              <button disabled={!!busy} onClick={() => edit("add")}>
                <Plus />
                添加远程
              </button>
              <i />
              <button
                disabled={!!busy}
                onClick={() => {
                  setInfo("");
                  void load(selected);
                }}
              >
                <RefreshCw />
                重新读取
              </button>
            </div>
            <div className="connectionList">
              {list.map((row) => (
                <button
                  key={row.name}
                  className={row.name === selected ? "chosen" : ""}
                  disabled={!!busy}
                  onClick={() => {
                    setSelected(row.name);
                    setError("");
                    setInfo("");
                  }}
                >
                  <Cloud />
                  <span>
                    <b>{row.name}</b>
                    <small>获取 · {row.url || "地址已隐藏或未配置"}</small>
                    <small>
                      推送 ·{" "}
                      {row.push ||
                        (row.separate_push ? "地址已隐藏" : "沿用获取地址")}
                    </small>
                  </span>
                </button>
              ))}
            </div>
            {current && (
              <>
                {current.multiple && (
                  <p>该远程有多个地址，仅显示首项。请在 Git 中逐项管理地址。</p>
                )}
                <div className="connectionBar connectionEdits">
                  <button
                    disabled={!!busy || !current.url}
                    onClick={() => test(current.url)}
                  >
                    检查连接
                  </button>
                  <button
                    disabled={!!busy}
                    onClick={() => {
                      close();
                      void fetchRemote(selected);
                    }}
                  >
                    获取分支
                  </button>
                  {(["rename", "url", "push", "remove"] as const).map((key) => (
                    <button
                      key={key}
                      className={key === "remove" ? "danger" : ""}
                      disabled={
                        !!busy ||
                        (current.multiple && (key === "push" || key === "url"))
                      }
                      onClick={() => edit(key)}
                    >
                      {titles[key]}
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {op && (
          <>
            <strong>
              {titles[op]} {op !== "add" && selected}
            </strong>
            {op === "add" && (
              <label>
                远程名称
                <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  disabled={!!busy}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="origin"
                />
              </label>
            )}
            {op === "rename" && (
              <label>
                新名称
                <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
                  disabled={!!busy}
                  value={value}
                  onChange={(e) => setValue(e.target.value)}
                />
              </label>
            )}
            {isUrl && (
              <label>
                {op === "push" ? "推送地址" : "获取地址"}
                <div>
                  <input autoCapitalize="none" autoCorrect="off" spellCheck={false}
                    disabled={!!busy}
                    placeholder={op === "push" ? "留空恢复为获取地址" : urlHint}
                    value={value}
                    onChange={(e) => {
                      setValue(e.target.value);
                      setInfo("");
                      setError("");
                    }}
                  />
                  <button
                    disabled={!!busy || !value.trim()}
                    onClick={() => test(value)}
                  >
                    检查连接
                  </button>
                </div>
              </label>
            )}
            {op === "remove" && (
              <p role="alert">
                将移除本地配置及 {selected}{" "}
                的远程跟踪分支，可能解除上游关联。不会删除服务器上的仓库或本地分支。
              </p>
            )}
            {op === "url" && (
              <p>
                修改后请重新获取分支。若未设置独立推送地址，推送也将使用新地址。
              </p>
            )}
            {op === "push" && (
              <p>推送地址应指向同一仓库。留空保存将取消独立推送地址。</p>
            )}
          </>
        )}
        <Notice busy={busy} error={error} info={info} />
        <div className="mergeActions">
          <button
            disabled={!!busy}
            onClick={() => (op && list.length ? edit() : close())}
          >
            {op ? "取消" : "完成"}
          </button>
          {op && (
            <button
              className={op === "remove" ? "danger" : "primary"}
              disabled={
                !!busy ||
                !name.trim() ||
                (op !== "remove" && op !== "push" && !value.trim()) ||
                (op === "push" && !value.trim() && !current?.separate_push)
              }
              onClick={save}
            >
              {op === "remove" ? "确认移除" : "保存"}
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}
