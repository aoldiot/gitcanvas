import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import {
  Columns2,
  Rows3,
  Maximize2,
  Minimize2,
  FileCode2,
  Code2,
  WrapText,
  X,
} from "lucide-react";
import type { Commit } from "../../lib/data";
import { workFiles } from "../../lib/workModel";
import { WorkDiff } from "../work/WorkDiff";
import type { WorkSnapshot } from "../work/WorkView";
import { MonacoEditor } from "../ide/MonacoEditor";
import { detectLanguage } from "../ide/monacoSetup";
import {
  draft,
  hasDrafts,
  publish,
  saveDraft,
  type Draft,
} from "../ide/drafts";
import "./historyEditor.css";

export type HistoryActions = {
  openIde: (branch: string, file: string) => void;
  saved: () => void;
  switched: (branch: string, start?: Commit) => void;
  refresh: (branch: string, msg: string, push: boolean) => Promise<void>;
};
type Props = {
  repo: string;
  file: string;
  commit: Commit;
  browsing: string;
  local: boolean;
  actions: HistoryActions;
  expanded: boolean;
  expand: (v: boolean) => void;
  pending: boolean;
  text: string;
};
type Session = Draft & { branch: string; head: string };
type Disk = { content: string; binary: boolean; tooLarge: boolean };

export function HistoryEditor({
  repo,
  file,
  commit,
  browsing,
  local,
  actions,
  expanded,
  expand,
  pending,
  text,
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [split, setSplit] = useState(expanded);
  const [wrap, setWrap] = useState(false);
  const [session, setSession] = useState<Session>();
  const [choice, setChoice] = useState<WorkSnapshot>();
  const [name, setName] = useState("");
  const [revision, setRevision] = useState("");
  const [original, setOriginal] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [cursor, setCursor] = useState({ line: 1, column: 1 });
  const [stats, setStats] = useState("");
  const line = useRef(1);
  const [panel, setPanel] = useState<WorkSnapshot>();
  const [selected, setSelected] = useState(new Map<string, string>());
  const [message, setMessage] = useState("");
  const [operation, setOperation] = useState("commit");
  const parent = commit.parents.split(" ")[0];
  const dirty = session && session.content !== session.savedContent;
  const status = () => invoke<WorkSnapshot>("work_status", { path: repo });
  const read = () =>
    invoke<Disk>("read_repo_file", { path: repo, relPath: file });
  const hash = (file: string) =>
    invoke<string>("history_fingerprint", { path: repo, file });
  const base = (revision: string) =>
    invoke<string>("read_head_file", { path: repo, relPath: file, revision });
  useEffect(() => {
    const d = dialog.current!;
    if (expanded && !d.open) {
      d.showModal();
      if (!session) setSplit(true);
    } else if (!expanded && d.open) d.close();
  }, [expanded]);
  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setNotice("");
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }
  async function open(s: WorkSnapshot) {
    const [disk, original] = await Promise.all([read(), base(s.head)]);
    if (disk.binary || disk.tooLarge)
      throw Error("二进制或超过 2 MB 的文件仅支持查看");
    const cached = draft(repo, s.branch, file);
    const d = cached ?? { content: disk.content, savedContent: disk.content };
    setSession({ ...d, branch: s.branch, head: s.head });
    setChoice(undefined);
    setOriginal(original);
    setRevision("");
    if (cached && cached.savedContent !== disk.content)
      setError("磁盘内容已变化，已保留草稿。请复制需要的内容后重新读取。");
    else publish(repo, s.branch, file, d);
  }
  function begin(n = 1) {
    line.current = n;
    void run(async () => {
      const s = await status();
      if (s.branch !== browsing) setChoice(s);
      else await open(s);
    });
  }
  function switchTo(branch: string, start?: Commit) {
    void run(async () => {
      if (!choice) return;
      if (hasDrafts(repo, choice.branch))
        throw Error("请先保存或放弃未保存的草稿");
      await invoke("history_switch", {
        path: repo,
        branch,
        expected: choice,
        start: start?.oid,
      });
      actions.switched(branch, start);
      setChoice(undefined);
      const s = await status();
      if (s.branch !== branch) throw Error("分支已变化，请重新打开");
      await open(s);
    });
  }
  function change(content: string) {
    if (!session) return;
    const next = { ...session, content };
    setSession(next);
    publish(repo, next.branch, file, next);
  }
  async function save() {
    if (!session || !dirty) return;
    await saveDraft(repo, session.branch, file, session, session.head);
    setSession({ ...session, savedContent: session.content });
    actions.saved();
  }
  function exit() {
    if (panel) {
      setPanel(undefined);
      return;
    }
    if (dirty && !window.confirm("退出编辑？未保存的草稿会保留在本次会话中。"))
      return;
    setSession(undefined);
    setChoice(undefined);
    setError("");
  }
  async function prepare() {
    if (!session) return;
    await save();
    const s = await status();
    if (s.branch !== session.branch || s.head !== session.head)
      throw Error("分支或 HEAD 已变化，请重新打开编辑器");
    const items = workFiles(s.files);
    if (!items.length) throw Error("工作区没有变更");
    const current = items.find((i) => i.path === file);
    const next = new Map<string, string>();
    if (current && !(current.staged && current.unstaged)) {
      const token = await hash(file);
      const disk = await read();
      if (disk.binary || disk.tooLarge || disk.content !== session.content)
        throw Error("文件已被外部修改，请重新读取");
      next.set(file, token);
    }
    setSelected(next);
    setPanel(s);
    setOperation("commit");
  }
  async function submit() {
    if (!panel || !selected.size) return;
    const stage = operation === "stage";
    await invoke("commit_selected_files", {
      path: repo,
      expected: panel,
      files: [...selected],
      message: stage ? null : message,
    });
    setPanel(undefined);
    if (stage) {
      actions.saved();
      setNotice("已暂存所选文件");
      return;
    }
    expand(false);
    setSession(undefined);
    setMessage("");
    await actions.refresh(panel.branch, "已提交所选文件", operation === "push");
  }
  return (
    <dialog
      ref={dialog}
      className="historyEditor"
      onCancel={(e) => {
        e.preventDefault();
        if (panel) setPanel(undefined);
        else expand(false);
      }}
      onKeyDownCapture={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && session) {
          e.preventDefault();
          e.stopPropagation();
          void run(panel ? submit : prepare);
        }
        if (e.key === "Escape" && !expanded && !busy && (session || choice)) {
          e.stopPropagation();
          exit();
        }
      }}
    >
      <div className="diffHeader">
        <FileCode2 size={14} />
        <code title={file}>{file}</code>
        <div className="diffModeSwitch">
          <button
            className={split ? "chosen" : ""}
            onClick={() => setSplit(true)}
          >
            <Columns2 size={13} />
            双栏
          </button>
          <button
            className={!split ? "chosen" : ""}
            onClick={() => setSplit(false)}
          >
            <Rows3 size={13} />
            单栏
          </button>
        </div>
        {session ? (
          <>
            <button disabled={!dirty || busy} onClick={() => void run(save)}>
              保存
            </button>
            <button
              className="hePrimary"
              disabled={busy}
              title="保存并选择提交文件 ⌘ Enter"
              onClick={() => void run(prepare)}
            >
              提交
            </button>
            <button title="退出编辑" disabled={busy} onClick={exit}>
              <X size={14} />
            </button>
          </>
        ) : (
          <button disabled={busy} onClick={() => begin()}>
            编辑
          </button>
        )}
        <button
          title={expanded ? "还原" : "放大"}
          onClick={() => expand(!expanded)}
        >
          {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}
        </button>
      </div>
      {notice && (
        <div role="status" className="heNotice">
          {notice}
        </div>
      )}
      {error && (
        <div role="status" className="heNotice">
          {error}
          {session && (
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  if (dirty && !window.confirm("放弃当前草稿，读取磁盘版本？"))
                    return;
                  const current = await status();
                  if (current.branch !== session.branch)
                    throw Error("当前分支已变化，请退出编辑后重新选择");
                  const disk = await read();
                  if (disk.binary || disk.tooLarge) throw Error("文件无法编辑");
                  publish(repo, session.branch, file, {
                    content: disk.content,
                    savedContent: disk.content,
                  });
                  setPanel(undefined);
                  await open(current);
                })
              }
            >
              重新读取
            </button>
          )}
          <button onClick={() => setError("")}>关闭</button>
        </div>
      )}
      {choice && (
        <div className="heChoice">
          <strong>
            当前分支 {choice.branch} · 正在浏览 {browsing}
          </strong>
          <div>
            <button
              className="hePrimary"
              disabled={busy}
              onClick={() => void run(() => open(choice))}
            >
              在 {choice.branch} 编辑
            </button>
            {local && (
              <button disabled={busy} onClick={() => switchTo(browsing)}>
                切换到 {browsing} 编辑
              </button>
            )}
          </div>
          <div>
            <input
              value={name}
              placeholder="新分支名称"
              onChange={(e) => setName(e.target.value)}
            />
            <button
              disabled={busy || !name.trim()}
              onClick={() => switchTo(name.trim(), commit)}
            >
              从 {commit.oid.slice(0, 8)} 新建并编辑
            </button>
            <button disabled={busy} onClick={exit}>
              取消
            </button>
          </div>
        </div>
      )}
      {!session && !choice && (
        <WorkDiff
          pending={pending}
          text={text}
          staged={false}
          split={split}
          onEdit={begin}
        />
      )}
      {session && (
        <>
          <div className="heTools">
            <strong title={session.branch}>⑂ {session.branch}</strong>
            <select
              aria-label="对比基准"
              disabled={busy}
              value={revision}
              onChange={(e) => {
                const v = e.target.value;
                void run(async () => {
                  setOriginal(await base(v || session.head));
                  setRevision(v);
                });
              }}
            >
              <option value="">当前 HEAD</option>
              <option value={commit.oid}>
                选中提交 {commit.oid.slice(0, 8)}
              </option>
              {parent && (
                <option value={parent}>上级提交 {parent.slice(0, 8)}</option>
              )}
            </select>
            <button
              title="自动换行"
              aria-pressed={wrap}
              onClick={() => setWrap(!wrap)}
            >
              <WrapText size={14} />
            </button>
            <button
              title="在代码编辑中打开"
              onClick={() => actions.openIde(session.branch, file)}
            >
              <Code2 size={14} />
            </button>
            <small>
              {stats} · {detectLanguage(file)} · UTF-8 · {cursor.line}:
              {cursor.column}
            </small>
            <span>{dirty ? "● 未保存" : "已保存"}</span>
            {dirty && (
              <button
                disabled={busy}
                onClick={() => {
                  if (window.confirm("放弃当前文件未保存的修改？"))
                    change(session.savedContent);
                }}
              >
                放弃草稿
              </button>
            )}
          </div>
          <div className="heBody">
            <MonacoEditor
              path={file}
              diffMode
              diffSideBySide={split}
              originalValue={original}
              value={session.content}
              initialLine={line.current}
              wordWrap={wrap}
              minimap={false}
              readOnly={busy || !!panel}
              onChange={change}
              onSave={() => void run(save)}
              onStats={setStats}
              onCursorChange={setCursor}
            />
          </div>
        </>
      )}
      {panel && (
        <div className="hePanel">
          <div className="heRow">
            <strong>
              提交到 {panel.branch} · 已选 {selected.size} 个文件
            </strong>
            <button disabled={busy} onClick={() => setPanel(undefined)}>
              <X size={14} />
            </button>
          </div>
          <section>
            {workFiles(panel.files).map((i) => {
              const blocked =
                i.staged && i.unstaged
                  ? "部分暂存，请到工作区处理"
                  : draft(repo, panel.branch, i.path)
                    ? "有未保存草稿"
                    : "";
              return (
                <label key={i.path}>
                  <input
                    type="checkbox"
                    checked={selected.has(i.path)}
                    disabled={!!blocked || busy}
                    onChange={() =>
                      void run(async () => {
                        const next = new Map(selected);
                        if (!next.delete(i.path))
                          next.set(i.path, await hash(i.path));
                        setSelected(next);
                      })
                    }
                  />
                  {i.indexCode}
                  {i.workCode} {i.path} {blocked}
                </label>
              );
            })}
          </section>
          <div className="heRow">
            {operation !== "stage" && (
              <input
                autoFocus
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="输入提交信息"
              />
            )}
            <select
              value={operation}
              onChange={(e) => setOperation(e.target.value)}
            >
              <option value="commit">提交</option>
              <option value="push">提交并推送</option>
              <option value="stage">仅暂存</option>
            </select>
            <button
              className="hePrimary"
              disabled={
                busy ||
                !selected.size ||
                (operation !== "stage" && !message.trim())
              }
              onClick={() => void run(submit)}
            >
              确认
            </button>
          </div>
        </div>
      )}
    </dialog>
  );
}
