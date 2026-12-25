import { searchRepositories } from "../../lib/repositorySearch";
import { useEffect, useRef, useState } from "react";
import { Channel } from "@tauri-apps/api/core";
import { invoke } from "../../lib/gitInvoke";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderSearch, Loader2 } from "lucide-react";
import { Modal } from "../git/Actions";

type Scan = {
  repositories: { path: string; issue: string | null }[];
  visited: number;
  skipped: number;
  stopped: boolean;
};

export function ScanDialog({
  root,
  saved,
  close,
  save,
  load,
}: {
  root: string;
  saved: string[];
  close: () => void;
  save: (paths: string[]) => void;
  load: (path: string) => void;
}) {
  const [directory, setDirectory] = useState(root);
  const [result, setResult] = useState<Scan>();
  const [selected, select] = useState(new Set<string>());
  const [query, search] = useState("");
  const [busy, setBusy] = useState(true);
  const [stopping, setStopping] = useState(false);
  const [progress, update] = useState([0, 0]);
  const [error, fail] = useState("");
  const started = useRef(false);
  const known = new Set(saved);
  async function scan(path: string) {
    setDirectory(path);
    setResult(undefined);
    setBusy(true);
    setStopping(false);
    update([0, 0]);
    search("");
    fail("");
    try {
      const channel = new Channel<[number, number]>();
      channel.onmessage = update;
      const data = await invoke<Scan>("scan_repositories", {
        root: path,
        progress: channel,
      });
      setResult(data);
      select(
        new Set(
          data.repositories
            .filter((r) => !r.issue && !known.has(r.path))
            .map((r) => r.path),
        ),
      );
    } catch (e) {
      fail(String(e));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void scan(root);
  }, [root]);
  async function choose() {
    try {
      const path = await open({
        directory: true,
        multiple: false,
        title: "选择扫描目录",
      });
      if (path) await scan(path);
    } catch (e) {
      fail(String(e));
    }
  }
  const rows = searchRepositories(result?.repositories ?? [], query, r => r.path);
  const available = rows.filter((r) => !r.issue && !known.has(r.path));
  const all = available.every((r) => selected.has(r.path));
  function toggle(paths: string[], checked: boolean) {
    const next = new Set(selected);
    for (const path of paths) {
      if (checked) next.add(path);
      else next.delete(path);
    }
    select(next);
  }
  return (
    <Modal title="扫描本地仓库" close={close} busy={busy}>
      <div className="scanPanel">
        <div className="scanLine">
          <span title={directory}>{directory}</span>
          {!busy && (
            <button onClick={choose}>
              <FolderSearch />
              更换目录
            </button>
          )}
        </div>
        {busy && (
          <div className="scanLine scanProgress">
            <Loader2 className="spin" />
            <div role="status">
              已扫描 {progress[0]} 个目录，发现 {progress[1]} 个仓库
            </div>
            <button
              disabled={stopping}
              onClick={async () => {
                setStopping(true);
                try {
                  await invoke("stop_scan");
                } catch (e) {
                  fail(String(e));
                  setStopping(false);
                }
              }}
            >
              {stopping ? "正在停止…" : "停止扫描"}
            </button>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
        {result && (
          <>
            <div className="scanSummary">
              {result.stopped ? "已停止，仅显示部分结果。" : "扫描完成。"}
              已扫描 {result.visited} 个目录，发现 {result.repositories.length}{" "}
              个仓库
              {result.skipped > 0 && (
                <div>跳过 {result.skipped} 个无法读取的路径或无效仓库。</div>
              )}
            </div>
            {result.repositories.length > 0 && (
              <>
                <div className="scanLine">
                  <input
                    type="search"
                    placeholder="模糊搜索仓库名，含 / 时搜索路径"
                    value={query}
                    onChange={(e) => search(e.target.value)}
                  />
                  <button
                    disabled={!available.length}
                    onClick={() =>
                      toggle(
                        available.map((r) => r.path),
                        !all,
                      )
                    }
                  >
                    {available.length && all ? "取消全选" : "全选"}
                    {query.trim() ? "匹配项" : ""}
                  </button>
                </div>
                <div className="scanResults">
                  {!rows.length && <p>没有匹配的仓库</p>}
                  {rows.map(({ path, issue }) => (
                    <div className="scanItem" key={path}>
                      <label>
                        <input
                          type="checkbox"
                          checked={selected.has(path)}
                          disabled={!!issue || known.has(path)}
                          onChange={(e) => toggle([path], e.target.checked)}
                        />
                        <span>
                          {path.split(/[\\/]/).pop()}
                          <small title={path}>{path}</small>
                        </span>
                      </label>
                      {issue ? (
                        <small>{issue}</small>
                      ) : (
                        <>
                          {known.has(path) && <small>已添加</small>}
                          <button onClick={() => load(path)}>打开</button>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
        {!busy && (
          <div className="mergeActions">
            <button onClick={() => scan(directory)}>重新扫描</button>
            <button onClick={close}>关闭</button>
            <button
              className="primary"
              disabled={!selected.size || !result}
              onClick={() => {
                try {
                  save([...selected]);
                } catch (e) {
                  fail("保存失败：" + String(e));
                }
              }}
            >
              添加已选（{selected.size}）
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
