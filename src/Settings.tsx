import { useEffect, useRef } from "react";
import { Monitor, Moon, Settings, Sun, X } from "lucide-react";

export type AppSettings = {
  theme: "system" | "light" | "dark";
  accent: string;
  fontSize: number;
};

export const defaultSettings: AppSettings = {
  theme: "system",
  accent: "#6652cd",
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
  { name: "星云紫", color: "#6652cd" },
  { name: "海洋蓝", color: "#2f7cf6" },
  { name: "翡翠绿", color: "#149e72" },
  { name: "琥珀橙", color: "#d97706" },
  { name: "绯红粉", color: "#d9467a" },
];

export function SettingsDialog({
  settings,
  update,
  close,
}: {
  settings: AppSettings;
  update: (next: AppSettings) => void;
  close: () => void;
}) {
  const modal = useRef<HTMLDialogElement>(null);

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
      <h3>
        <Settings size={16} />
        设置
        <small className="badge synced">⌘,</small>
        <i />
        <button title="关闭" onClick={close}>
          <X />
        </button>
      </h3>
      <div className="settingsBody">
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
                  "swatch " + (settings.accent === a.color ? "chosen" : "")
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
      </div>
      <div className="mergeActions">
        <button
          onClick={() => update(defaultSettings)}
        >
          恢复默认
        </button>
        <button className="primary" onClick={close}>
          完成
        </button>
      </div>
    </dialog>
  );
}
