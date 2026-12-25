import { isTauri, invoke } from "@tauri-apps/api/core";
import type { useUpdates } from "./Updates";
import { useEffect, useRef, useState } from "react";
import {
  Github,
  ArrowUpRight,
  Info,
  Keyboard,
  Monitor,
  Moon,
  Palette,
  Settings,
  Sun,
  X,
} from "lucide-react";

export type AppSettings = {
  theme: "system" | "light" | "dark";
  accent: string;
  fontSize: number;
};

export const defaultSettings: AppSettings = {
  theme: "system",
  accent: "#7c6af7",
  fontSize: 13,
};

export function loadSettings(): AppSettings {
  try {
    const raw = localStorage.getItem("gitcanvas:settings");
    if (!raw) return defaultSettings;
    return { ...defaultSettings, ...JSON.parse(raw) };
  } catch {
    return defaultSettings;
  }
}

export function applySettings(s: AppSettings) {
  const root = document.documentElement;
  if (s.theme === "system") {
    delete root.dataset.theme;
    root.style.colorScheme = "light dark";
  } else {
    root.dataset.theme = s.theme;
    root.style.colorScheme = s.theme;
  }
  root.style.setProperty("--user-accent", s.accent);
  root.style.setProperty("--font-size", s.fontSize + "px");
}

const accents = [
  { name: "星云紫", color: "#7c6af7" },
  { name: "海洋蓝", color: "#3b82f6" },
  { name: "翡翠绿", color: "#10b981" },
  { name: "琥珀橙", color: "#f59e0b" },
  { name: "绯红粉", color: "#ec4899" },
];

type Tab = "appearance" | "shortcuts" | "about";

export function SettingsDialog({
  updates,
  showUpdates,
  settings,
  update,
  close,
}: {
  updates: ReturnType<typeof useUpdates>;
  showUpdates: boolean;
  settings: AppSettings;
  update: (next: AppSettings) => void;
  close: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);
  const [tab, setTab] = useState<Tab>(showUpdates ? "about" : "appearance");

  useEffect(() => {
    const el = modal.current!;
    el.showModal();
    return () => el.close();
  }, []);

  return (
    <dialog
      ref={modal}
      className="settingsDialog"
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div className="settingsHeader">
        <h3>
          <Settings size={16} />
          设置
          <i />
          <button title="关闭" onClick={close}>
            <X />
          </button>
        </h3>
      </div>

      <div className="settingsSplit">
        <aside className="settingsNav">
          <button
            className={tab === "appearance" ? "chosen" : ""}
            onClick={() => setTab("appearance")}
          >
            <Palette size={15} />
            <span>外观</span>
          </button>
          <button
            className={tab === "shortcuts" ? "chosen" : ""}
            onClick={() => setTab("shortcuts")}
          >
            <Keyboard size={15} />
            <span>快捷键</span>
          </button>
          <button
            className={tab === "about" ? "chosen" : ""}
            onClick={() => setTab("about")}
          >
            <Info size={15} />
            <span>关于与更新</span>
          </button>
          <button
            className="projectHome"
            onClick={() => {
              if (isTauri())
                void invoke("open_project_home").catch(() =>
                  window.alert(
                    "无法打开仓库，请访问 https://github.com/aoldiot/gitcanvas",
                  ),
                );
              else
                window.open(
                  "https://github.com/aoldiot/gitcanvas",
                  "_blank",
                  "noopener",
                );
            }}
          >
            <Github size={16} />
            GitHub 仓库
            <ArrowUpRight size={14} />
          </button>
        </aside>

        <div className="settingsContent" data-tab={tab} key={tab}>
          {tab === "appearance" && (
            <>
              <h4>外观</h4>
              <div className="settingRow">
                <div>
                  <strong>外观主题</strong>
                  <p>切换浅色、深色或跟随系统外观</p>
                </div>
                <div className="themeChoices">
                  {(
                    [
                      ["system", "跟随系统", <Monitor size={14} key="s" />],
                      ["light", "浅色", <Sun size={14} key="l" />],
                      ["dark", "深色", <Moon size={14} key="d" />],
                    ] as const
                  ).map(([key, label, icon]) => (
                    <button
                      key={key}
                      className={settings.theme === key ? "chosen" : ""}
                      onClick={() => update({ ...settings, theme: key })}
                    >
                      {icon}
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="settingRow">
                <div>
                  <strong>主题强调色</strong>
                  <p>自定义选中态、按钮与高亮配色</p>
                </div>
                <div className="accentSwatches">
                  {accents.map((a) => (
                    <button
                      key={a.color}
                      title={a.name}
                      className={
                        "swatch " +
                        (settings.accent === a.color ? "chosen" : "")
                      }
                      style={{ background: a.color }}
                      onClick={() => update({ ...settings, accent: a.color })}
                    />
                  ))}
                </div>
              </div>

              <div className="settingRow">
                <div>
                  <strong>界面字号</strong>
                  <p>调整界面与提交卡片的文字大小</p>
                </div>
                <div className="themeChoices">
                  {[
                    [12, "紧凑"],
                    [13, "标准"],
                    [14, "舒适"],
                  ].map(([size, label]) => (
                    <button
                      key={size}
                      className={settings.fontSize === size ? "chosen" : ""}
                      onClick={() =>
                        update({ ...settings, fontSize: size as number })
                      }
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {tab === "shortcuts" && (
            <>
              <h4>快捷键</h4>
              <div className="shortcutList">
                {[
                  ["打开设置", "⌘ ,"],
                  ["撤销未推送提交", "⌘ Z"],
                  ["恢复已撤销提交", "⌘ ⇧ Z"],
                  ["拖动画布", "左键拖动空白"],
                  ["框选多个提交", "右键拖动空白"],
                  ["多选 / 取消节点", "⌘ + 单击"],
                  ["首尾区间连选", "Shift + 单击"],
                  ["临时抓手平移", "按住 Space"],
                  ["画布缩放", "⌘ + 滚轮"],
                ].map(([label, keys]) => (
                  <div className="shortcutRow" key={label}>
                    <span>{label}</span>
                    <kbd>{keys}</kbd>
                  </div>
                ))}
              </div>
            </>
          )}

          {tab === "about" && updates.panel}
        </div>
      </div>

      <div className="settingsFooter">
        {tab === "about" ? (
          updates.footer(close)
        ) : (
          <>
            {tab === "appearance" && (
              <button onClick={() => update(defaultSettings)}>恢复默认</button>
            )}
            <i />
            <button className="primary" onClick={close}>
              完成
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}
