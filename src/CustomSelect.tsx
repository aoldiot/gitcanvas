import { useEffect, useRef, useState, type ReactNode } from "react";
import { Calendar, Check, ChevronDown } from "lucide-react";

export type SelectOption = { value: string; label: string };

export function CustomSelect({
  icon,
  prefix,
  value,
  options,
  onChange,
  title,
}: {
  icon?: ReactNode;
  prefix?: string;
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const current = options.find((o) => o.value === value)?.label ?? value;

  return (
    <div ref={ref} className="cSelect">
      <button
        type="button"
        className={"cSelectBtn " + (open ? "open" : "")}
        title={title}
        onClick={() => setOpen(!open)}
      >
        {icon}
        {prefix && <span className="cSelectPrefix">{prefix}</span>}
        <span className="cSelectVal">{current}</span>
        <ChevronDown size={13} className="cSelectCaret" />
      </button>
      {open && (
        <div className="cSelectMenu">
          {options.map((o) => (
            <button
              key={o.value}
              type="button"
              className={o.value === value ? "selected" : ""}
              onClick={() => {
                onChange(o.value);
                setOpen(false);
              }}
            >
              <span>{o.label}</span>
              {o.value === value && <Check size={13} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

export function MultiSelect({
  icon,
  values,
  options,
  placeholder,
  countPrefix = "已选",
  countSuffix = "项",
  onChange,
  title,
}: {
  icon?: ReactNode;
  values: string[];
  options: SelectOption[];
  placeholder: string;
  countPrefix?: string;
  countSuffix?: string;
  onChange: (values: string[]) => void;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const selectedSet = new Set(values);
  const label =
    values.length === 0
      ? placeholder
      : values.length === 1
        ? (options.find((o) => o.value === values[0])?.label ?? values[0])
        : `${countPrefix} ${values.length} ${countSuffix}`;

  function toggle(val: string) {
    if (selectedSet.has(val)) {
      onChange(values.filter((v) => v !== val));
    } else {
      onChange([...values, val]);
    }
  }

  return (
    <div ref={ref} className="cSelect">
      <button
        type="button"
        className={"cSelectBtn " + (open ? "open" : "") + (values.length ? " active" : "")}
        title={title}
        onClick={() => setOpen(!open)}
      >
        {icon}
        <span className="cSelectVal">{label}</span>
        <ChevronDown size={13} className="cSelectCaret" />
      </button>
      {open && (
        <div className="cSelectMenu multiMenu">
          <button
            type="button"
            className={values.length === 0 ? "selected" : ""}
            onClick={() => onChange([])}
          >
            <span>{placeholder}</span>
            {values.length === 0 && <Check size={13} />}
          </button>
          {options.map((o) => {
            const checked = selectedSet.has(o.value);
            return (
              <button
                key={o.value}
                type="button"
                className={checked ? "selected" : ""}
                onClick={() => toggle(o.value)}
              >
                <span className="multiOption">
                  <input
                    type="checkbox"
                    readOnly
                    checked={checked}
                    tabIndex={-1}
                  />
                  <span>{o.label}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export type DateFilter = {
  preset: "all" | "today" | "3d" | "7d" | "30d" | "custom";
  from: string; // YYYY-MM-DD
  to: string; // YYYY-MM-DD
};

export const emptyDateFilter: DateFilter = {
  preset: "30d",
  from: "",
  to: "",
};

export function dateFilterBounds(f: DateFilter): { min: number; max: number } {
  const now = new Date();
  if (f.preset === "all") return { min: 0, max: 0 };
  if (f.preset === "today") {
    const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    return { min: Math.floor(start.getTime() / 1000), max: 0 };
  }
  if (f.preset === "3d") {
    return { min: Math.floor(Date.now() / 1000) - 3 * 86400, max: 0 };
  }
  if (f.preset === "7d") {
    return { min: Math.floor(Date.now() / 1000) - 7 * 86400, max: 0 };
  }
  if (f.preset === "30d") {
    return { min: Math.floor(Date.now() / 1000) - 30 * 86400, max: 0 };
  }
  const min = f.from ? Math.floor(new Date(f.from + "T00:00:00").getTime() / 1000) : 0;
  const max = f.to ? Math.floor(new Date(f.to + "T23:59:59").getTime() / 1000) : 0;
  return { min: Number.isFinite(min) ? min : 0, max: Number.isFinite(max) ? max : 0 };
}

export function DateRangePicker({
  value,
  onChange,
}: {
  value: DateFilter;
  onChange: (next: DateFilter) => void;
}) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState(value.from);
  const [to, setTo] = useState(value.to);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setFrom(value.from);
    setTo(value.to);
  }, [value.from, value.to]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const label =
    value.preset === "all"
      ? "全部日期"
      : value.preset === "today"
        ? "今天"
        : value.preset === "3d"
          ? "近 3 天"
          : value.preset === "7d"
            ? "近一周"
            : value.preset === "30d"
              ? "近 1 个月"
              : `${value.from || "…"} ~ ${value.to || "…"}`;

  const presets: Array<[DateFilter["preset"], string]> = [
    ["all", "全部"],
    ["today", "今天"],
    ["3d", "近 3 天"],
    ["7d", "近一周"],
    ["30d", "近 1 个月"],
  ];

  return (
    <div ref={ref} className="cSelect">
      <button
        type="button"
        className={
          "cSelectBtn " +
          (open ? "open " : "") +
          (value.preset !== "all" ? "activeFilter" : "")
        }
        onClick={() => setOpen(!open)}
      >
        <Calendar size={13} />
        <span className="cSelectVal">{label}</span>
        <ChevronDown size={13} className="cSelectCaret" />
      </button>
      {open && (
        <div className="datePop">
          <div className="datePresets">
            {presets.map(([key, text]) => (
              <button
                key={key}
                type="button"
                className={value.preset === key ? "chosen" : ""}
                onClick={() => {
                  onChange({ preset: key, from: "", to: "" });
                  setOpen(false);
                }}
              >
                {text}
              </button>
            ))}
          </div>
          <div className="dateCustom">
            <label>
              <span>开始</span>
              <input
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
              />
            </label>
            <label>
              <span>结束</span>
              <input
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
              />
            </label>
          </div>
          <div className="dateActions">
            <button
              type="button"
              onClick={() => {
                onChange(emptyDateFilter);
                setOpen(false);
              }}
            >
              重置
            </button>
            <button
              type="button"
              className="primary"
              disabled={!from && !to}
              onClick={() => {
                onChange({ preset: "custom", from, to });
                setOpen(false);
              }}
            >
              应用范围
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
