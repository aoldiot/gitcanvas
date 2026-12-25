import { useEffect, useMemo, useRef, useState } from "react";
import { getVersion } from "@tauri-apps/api/app";
import { isTauri } from "@tauri-apps/api/core";
import { relaunch } from "@tauri-apps/plugin-process";
import { check, type Update } from "@tauri-apps/plugin-updater";
import {
  CircleAlert,
  CircleArrowUp,
  CircleCheck,
  Download,
  Info,
  RefreshCw,
} from "lucide-react";
import { restartWhenIdle } from "../../lib/gitInvoke";
import { releaseLines } from "../../lib/updateNotes";
import "../../styles/updates.css";

const logo = new URL("../../../logo.svg", import.meta.url).href;
const prefix = "gitcanvas:update:";
const read = (key: string) => localStorage.getItem(prefix + key);
const save = (key: string, value: string) =>
  localStorage.setItem(prefix + key, value);
const mb = (bytes: number) => (bytes / 1048576).toFixed(1);
type Phase =
  | "idle"
  | "checking"
  | "latest"
  | "available"
  | "skipped"
  | "downloading"
  | "installing"
  | "installed"
  | "checkFailed"
  | "failed";

export function useUpdates() {
  const [version, setVersion] = useState("");
  const [auto, setAuto] = useState(() => read("auto") !== "off");
  const [update, setUpdate] = useState<Update | null>(null);
  const [notice, setNotice] = useState(false);
  const [phase, setPhase] = useState<Phase>("idle");
  const [error, setError] = useState("");
  const [progress, setProgress] = useState({ bytes: 0, total: 0 });
  const lock = useRef(false);
  const busy = phase === "downloading" || phase === "installing";
  const installed = phase === "installed";
  const canCheck = isTauri() && !busy && !installed && phase !== "checking";

  async function inspect(manual = true) {
    if (lock.current || !canCheck) return;
    lock.current = true;
    setPhase("checking");
    setNotice(false);
    setError("");
    if (update) void update.close().catch(() => {});
    setUpdate(null);
    try {
      const next = await check({ timeout: 15000 });
      const skipped = next && !manual && next.version === read("skip");
      setUpdate(next);
      setNotice(!!next && !manual && !skipped);
      setPhase(!next ? "latest" : skipped ? "skipped" : "available");
    } catch (e) {
      setPhase("checkFailed");
      setError(String(e));
    } finally {
      lock.current = false;
    }
  }

  useEffect(() => {
    if (isTauri()) void getVersion().then(setVersion);
  }, []);
  useEffect(() => {
    if (!isTauri() || !auto || phase !== "idle") return;
    const timer = setTimeout(() => {
      const now = Date.now(),
        age = now - Number(read("last"));
      if (age >= 0 && age < 86400000) return;
      save("last", String(now));
      void inspect(false);
    }, 2500);
    return () => clearTimeout(timer);
  }, [auto, phase]);

  async function install() {
    if (!update || lock.current || !["available", "failed"].includes(phase))
      return;
    lock.current = true;
    setNotice(false);
    setPhase("downloading");
    setError("");
    let total = 0,
      bytes = 0;
    setProgress({ bytes, total });
    try {
      await update.downloadAndInstall(
        (event) => {
          if (event.event === "Started") total = event.data.contentLength ?? 0;
          if (event.event === "Progress") bytes += event.data.chunkLength;
          if (event.event === "Finished") setPhase("installing");
          setProgress({ bytes, total });
        },
        { timeout: 300000 },
      );
      setPhase("installed");
      setNotice(true);
    } catch (e) {
      setPhase("failed");
      setError(String(e));
      setNotice(true);
    } finally {
      lock.current = false;
    }
  }

  const target = update ? "v" + update.version : "";
  const { bytes, total } = progress;
  const percent =
    total > 0 ? Math.min(100, Math.floor((bytes * 100) / total)) : undefined;
  const states = {
    idle: [
      Info,
      "软件更新",
      isTauri()
        ? "点击「检查更新」获取最新版本。"
        : "请在桌面客户端中检查更新。",
    ],
    checking: [RefreshCw, "正在检查更新…", "正在连接 GitHub…"],
    available: [
      CircleArrowUp,
      "发现新版本 " + target,
      "下载后将自动校验并安装，重启时间由你决定。",
    ],
    skipped: [
      Info,
      "已跳过 " + target,
      "此版本不会再提醒你，仍可手动检查更新。",
    ],
    latest: [CircleCheck, "已是最新版本", "你正在使用最新版本的 GitCanvas。"],
    downloading: [Download, "正在下载 " + target, "下载完成后将自动校验并安装"],
    installing: [Download, "正在校验签名并安装", "请保持 GitCanvas 运行。"],
    installed: [
      CircleCheck,
      target + " 已安装",
      "保存当前输入后，重启 GitCanvas 即可使用新版本。",
    ],
    checkFailed: [CircleAlert, "检查更新失败", "请检查网络连接后重试。"],
    failed: [
      CircleAlert,
      "下载或安装失败",
      "请检查网络连接和应用目录的写入权限后重试。",
    ],
  } as const;
  const [Icon, title, hint] = states[phase];
  const lines = useMemo(() => releaseLines(update?.body ?? ""), [update]);
  const panel = (
    <>
      <div className="updateIdentity">
        <img src={logo} alt="" width="54" height="54" />
        <div>
          <b>GitCanvas</b>
          <div className="updateMeta">
            {version
              ? "当前版本 " + version + " · Apple Silicon"
              : "可视化 Git 桌面客户端"}
          </div>
        </div>
        {canCheck && phase !== "checkFailed" && (
          <button onClick={() => inspect()}>
            <RefreshCw size={14} />
            检查更新
          </button>
        )}
      </div>
      <div className="updateState" data-phase={phase}>
        <div className="updateTitle" role="status">
          <Icon size={17} />
          {title}
          {phase === "downloading" && percent !== undefined && (
            <span>{percent}%</span>
          )}
        </div>
        {phase === "downloading" && (
          <progress aria-label="更新下载进度" max={100} value={percent} />
        )}
        <div className="updateMeta">
          {phase === "downloading" && (
            <span>
              {mb(bytes)}
              {total > 0 && " / " + mb(total)} MB
            </span>
          )}
          <span>{hint}</span>
        </div>
        {error &&
          (installed ? (
            <div role="alert">{error}</div>
          ) : (
            <details>
              <summary>错误详情</summary>
              {error}
            </details>
          ))}
      </div>
      {update && phase !== "skipped" && (
        <div className="updateChanges">
          <div className="updateHeading">
            <b>更新内容</b>
            <span>{target}</span>
          </div>
          {lines.length ? (
            lines.map(({ label, text }, i) => (
              <div className="updateEntry" key={i}>
                <span data-label={label}>{label}</span>
                {text}
              </div>
            ))
          ) : (
            <p>此版本没有附加说明。</p>
          )}
        </div>
      )}
      <label className="updateAuto">
        <div>
          <b>启动时自动检查更新</b>
          <div className="updateMeta">每天最多检查一次，确认后才会下载。</div>
        </div>
        <input
          type="checkbox"
          role="switch"
          checked={auto}
          disabled={!isTauri()}
          onChange={(e) => {
            setAuto(e.target.checked);
            save("auto", e.target.checked ? "on" : "off");
          }}
        />
      </label>
    </>
  );

  function footer(close: () => void) {
    if (busy)
      return (
        <>
          <span>
            {phase === "downloading"
              ? "关闭设置后，下载会在后台继续。"
              : "关闭设置后，安装会在后台继续。"}
          </span>
          <button className="primary" onClick={close}>
            {phase === "downloading" ? "后台下载" : "后台安装"}
          </button>
        </>
      );
    if (installed)
      return (
        <>
          <button onClick={close}>稍后重启</button>
          <button
            className="primary"
            onClick={() =>
              restartWhenIdle(relaunch).catch((e) => setError(String(e)))
            }
          >
            立即重启
          </button>
        </>
      );
    if (phase === "available" && update)
      return (
        <>
          <button
            className="skipUpdate"
            onClick={() => {
              save("skip", update.version);
              setNotice(false);
              setPhase("skipped");
            }}
          >
            跳过此版本
          </button>
          <button
            onClick={() => {
              setNotice(false);
              close();
            }}
          >
            稍后提醒
          </button>
          <button className="primary" onClick={install}>
            立即更新
          </button>
        </>
      );
    if (phase === "failed" || phase === "checkFailed")
      return (
        <>
          <button onClick={close}>稍后再试</button>
          <button
            className="primary"
            onClick={() => (phase === "failed" ? install() : inspect())}
          >
            {phase === "failed" ? "重新下载" : "重新检查"}
          </button>
        </>
      );
    return (
      <button className="primary" onClick={close}>
        完成
      </button>
    );
  }

  return {
    panel,
    footer,
    notice,
    dismiss: () => setNotice(false),
    noticeText: installed
      ? "重启生效"
      : phase === "failed"
        ? "更新失败"
        : "发现新版本",
  };
}
