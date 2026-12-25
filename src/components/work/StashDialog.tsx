import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { ArchiveRestore, Loader2, Trash2, X } from "lucide-react";
import { ago } from "../../lib/data";

export type StashFile = {
  path: string;
  status: string;
  untracked: boolean;
};

export type StashEntry = {
  ref_name: string;
  oid: string;
  message: string;
  time: number;
  files: StashFile[];
};

function splitPath(full: string) {
  const idx = full.lastIndexOf("/");
  if (idx < 0) return { name: full, dir: "" };
  return { name: full.slice(idx + 1), dir: full.slice(0, idx) };
}

export function StashDialog({
  repo,
  close,
  restored,
}: {
  repo: string;
  close: () => void;
  restored: (message?: string) => Promise<void>;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [entries, setEntries] = useState<StashEntry[]>([]);
  const [activeRef, setActiveRef] = useState<string>("");
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [dropAfter, setDropAfter] = useState(true);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function loadStashes(preferRef?: string) {
    setLoading(true);
    setError("");
    try {
      const list = await invoke<StashEntry[]>("stash_list", { path: repo });
      setEntries(list);
      const next =
        (preferRef && list.find((e) => e.ref_name === preferRef)) || list[0];
      if (next) {
        setActiveRef(next.ref_name);
        setChecked(new Set(next.files.map((f) => f.path)));
      } else {
        setActiveRef("");
        setChecked(new Set());
      }
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    void loadStashes();
    return () => el.close();
  }, [repo]);

  const current = entries.find((e) => e.ref_name === activeRef) ?? entries[0];
  const files = current?.files ?? [];
  const selectedPaths = files
    .map((f) => f.path)
    .filter((p) => checked.has(p));
  const allSelected = files.length > 0 && selectedPaths.length === files.length;

  function selectEntry(entry: StashEntry) {
    setActiveRef(entry.ref_name);
    setChecked(new Set(entry.files.map((f) => f.path)));
    setError("");
  }

  function toggleFile(fp: string) {
    setChecked((old) => {
      const next = new Set(old);
      if (next.has(fp)) next.delete(fp);
      else next.add(fp);
      return next;
    });
  }

  async function applyRestore() {
    if (!current || !selectedPaths.length || busy) return;
    setBusy(true);
    setError("");
    try {
      const msg = await invoke<string>("stash_restore_files", {
        path: repo,
        stashRef: current.ref_name,
        files: selectedPaths,
        dropAfter: allSelected && dropAfter,
      });
      await restored(msg);
      close();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  async function dropCurrent() {
    if (!current || busy) return;
    setBusy(true);
    setError("");
    try {
      await invoke("stash_drop", {
        path: repo,
        stashRef: current.ref_name,
      });
      await restored();
      await loadStashes();
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <dialog
      ref={modal}
      className="stashDialog"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) close();
      }}
    >
      <div className="reviewDialogHead">
        <h3>
          <ArchiveRestore size={16} />
          恢复储藏文件
          <i />
          <button title="关闭" disabled={busy} onClick={close}>
            <X />
          </button>
        </h3>
        <div className="reviewDialogMeta">
          选择要恢复的储藏记录和文件（支持多选文件部分恢复）
        </div>
      </div>

      {loading ? (
        <div className="conflictEmpty">
          <Loader2 size={18} className="spin" />
          <span>正在读取恢复区文件…</span>
        </div>
      ) : entries.length === 0 ? (
        <div className="conflictEmpty">
          <span>恢复区为空，暂无可恢复的储藏记录</span>
        </div>
      ) : (
        <div className="stashBody">
          {entries.length > 1 && (
            <div className="stashSidebar">
              <h4>储藏记录 ({entries.length})</h4>
              <div className="stashList">
                {entries.map((entry) => (
                  <button
                    key={entry.ref_name}
                    className={
                      "stashItem " +
                      (entry.ref_name === current?.ref_name ? "selected" : "")
                    }
                    onClick={() => selectEntry(entry)}
                  >
                    <span className="stashItemTitle">{entry.message}</span>
                    <footer>
                      <code>{entry.ref_name}</code>
                      <span>{entry.files.length} 个文件</span>
                      <span>{ago(entry.time)}</span>
                    </footer>
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="stashFilesPane">
            {current && (
              <div className="stashFilesHead">
                <label className="workCheckAll">
                  <input
                    type="checkbox"
                    disabled={busy || !files.length}
                    checked={allSelected}
                    onChange={() =>
                      setChecked(
                        allSelected
                          ? new Set()
                          : new Set(files.map((f) => f.path)),
                      )
                    }
                  />
                  <span>
                    全选 ({selectedPaths.length} / {files.length})
                  </span>
                </label>
                <span className="stashEntryCaption" title={current.message}>
                  <code>{current.ref_name}</code> · {current.message}
                </span>
                <button
                  className="stashDropBtn"
                  disabled={busy}
                  title="删除此条储藏记录"
                  onClick={() => void dropCurrent()}
                >
                  <Trash2 size={13} />
                  删除储藏
                </button>
              </div>
            )}

            <div className="stashFileList">
              {files.length === 0 ? (
                <p className="emptyDiff">此储藏记录没有文件变更</p>
              ) : (
                files.map((f) => {
                  const { name, dir } = splitPath(f.path);
                  const isChecked = checked.has(f.path);
                  return (
                    <label key={f.path} className="stashFileRow">
                      <input
                        type="checkbox"
                        disabled={busy}
                        checked={isChecked}
                        onChange={() => toggleFile(f.path)}
                      />
                      <code className={"st st-" + f.status}>{f.status}</code>
                      <span className="workFileName">{name}</span>
                      {dir && <small className="dirHint">{dir}</small>}
                    </label>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {error && (
        <p className="workError" role="alert" style={{ margin: "0 16px" }}>
          {error}
        </p>
      )}

      <div className="conflictFooter">
        {allSelected && current ? (
          <label className="groupCheck">
            <input
              type="checkbox"
              disabled={busy}
              checked={dropAfter}
              onChange={(e) => setDropAfter(e.target.checked)}
            />
            恢复全部文件后移除此储藏记录
          </label>
        ) : (
          <span className="resolveProgress">
            部分恢复时将保留原储藏记录，方便继续恢复其余文件
          </span>
        )}
        <i />
        <button disabled={busy} onClick={close}>
          取消
        </button>
        <button
          className="primary"
          disabled={busy || loading || selectedPaths.length === 0}
          onClick={() => void applyRestore()}
        >
          {busy ? (
            <>
              <Loader2 size={14} className="spin" />
              恢复中…
            </>
          ) : (
            <>
              <ArchiveRestore size={14} />
              恢复选中文件 ({selectedPaths.length})
            </>
          )}
        </button>
      </div>
    </dialog>
  );
}
