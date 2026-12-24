import { useEffect, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import { restartWhenIdle } from "./gitInvoke";

const prefix = "gitcanvas:update:";
const read = (key: string) => localStorage.getItem(prefix + key);
const save = (key: string, value: string) =>
  localStorage.setItem(prefix + key, value);

export function useUpdates() {
  const [version, setVersion] = useState("");
  const [auto, setAuto] = useState(() => read("auto") !== "off");
  const [update, setUpdate] = useState<Update | null>(null);
  const [notice, setNotice] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState<number>();
  const [phase, setPhase] = useState<
    "idle" | "checking" | "installing" | "installed"
  >("idle");
  const lock = useRef(false);

  async function inspect(manual = true) {
    if (lock.current || phase !== "idle") return;
    lock.current = true;
    setPhase("checking");
    setStatus("正在检查更新…");
    setError("");
    try {
      const next = await check({ timeout: 15000 });
      if (update) void update.close().catch(() => {});
      setUpdate(next);
      setNotice(!!next && !manual && next.version !== read("skip"));
      setStatus(next ? "" : "已是最新版本");
    } catch (e) {
      setStatus("");
      setError("检查失败，请确认 GitHub 可访问且已有正式版本。" + String(e));
    } finally {
      lock.current = false;
      setPhase("idle");
    }
  }

  useEffect(() => {
    if (!isTauri()) return;
    void getVersion().then(setVersion);
    if (!auto || phase !== "idle" || update || error || status) return;
    const timer = setTimeout(() => {
      const now = Date.now();
      const age = now - Number(read("last"));
      if (age >= 0 && age < 86400000) return;
      save("last", String(now));
      void inspect(false);
    }, 2500);
    return () => clearTimeout(timer);
  }, [auto, phase, update, error, status]);

  async function install() {
    if (!update || lock.current || phase !== "idle") return;
    lock.current = true;
    setPhase("installing");
    setError("");
    setProgress(undefined);
    setStatus("正在连接 GitHub…");
    let total = 0,
      bytes = 0;
    try {
      await update.downloadAndInstall(
        (event) => {
          if (event.event === "Started") total = event.data.contentLength ?? 0;
          if (event.event === "Progress") {
            bytes += event.data.chunkLength;
            if (total) setProgress(bytes / total);
            setStatus(
              total
                ? "正在下载 " + Math.floor((bytes / total) * 100) + "%"
                : "已下载 " + (bytes / 1048576).toFixed(1) + " MB",
            );
          }
          if (event.event === "Finished") setStatus("正在校验签名并安装…");
        },
        { timeout: 300000 },
      );
      setPhase("installed");
      setStatus("安装完成，重启后生效。请先保存未提交的输入。");
      setNotice(true);
    } catch (e) {
      setPhase("idle");
      setStatus("");
      setError("下载或安装失败。" + String(e));
    } finally {
      lock.current = false;
    }
  }

  const panel = (
    <>
      <div className="settingRow">
        <strong>GitCanvas {version && "v" + version}</strong>
        <button
          disabled={!isTauri() || phase !== "idle"}
          onClick={() => inspect()}
        >
          检查更新
        </button>
      </div>
      <label className="updateAuto">
        <input
          type="checkbox"
          checked={auto}
          disabled={!isTauri()}
          onChange={(e) => {
            setAuto(e.target.checked);
            save("auto", e.target.checked ? "on" : "off");
          }}
        />
        启动时自动检查更新（每天最多一次）
      </label>
      <section className="updatePanel">
        {!isTauri() && "请在桌面客户端中检查更新。"}
        {update && (
          <>
            <strong>
              v{update.version} {phase === "installed" ? "已安装" : "可用"}
            </strong>
            <div className="updateNotes">
              {update.body || "此版本没有附加说明。"}
            </div>
          </>
        )}
        {phase === "installing" && <progress max={1} value={progress} />}
        <div role="status">{status}</div>
        {error && <div role="alert">{error}</div>}
        {phase === "installed" && (
          <button
            className="primary"
            onClick={() =>
              restartWhenIdle(relaunch).catch((e) => setError(String(e)))
            }
          >
            立即重启
          </button>
        )}
        {update && phase === "idle" && (
          <div className="updateActions">
            <button className="primary" onClick={install}>
              {error ? "重试安装" : "立即更新"}
            </button>
            <button
              onClick={() => {
                save("skip", update.version);
                setNotice(false);
                setStatus("已跳过此版本，仍可手动安装。");
              }}
            >
              跳过此版本
            </button>
          </div>
        )}
      </section>
    </>
  );
  return {
    panel,
    notice,
    dismiss: () => setNotice(false),
    installed: phase === "installed",
  };
}
