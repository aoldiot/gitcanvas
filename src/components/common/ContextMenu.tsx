import { useEffect, useRef, type ReactNode } from "react";

export type MenuItem =
  | { divider: true }
  | {
      label: string;
      icon?: ReactNode;
      danger?: boolean;
      disabled?: boolean;
      onClick: () => void;
    };

export type ContextMenuState = {
  x: number;
  y: number;
  items: MenuItem[];
};

export function ContextMenu({
  menu,
  close,
}: {
  menu: ContextMenuState;
  close: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const down = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) close();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    window.addEventListener("pointerdown", down);
    window.addEventListener("keydown", key);
    window.addEventListener("blur", close);
    return () => {
      window.removeEventListener("pointerdown", down);
      window.removeEventListener("keydown", key);
      window.removeEventListener("blur", close);
    };
  }, [close]);

  const left = Math.min(menu.x, window.innerWidth - 210);
  const top = Math.min(menu.y, window.innerHeight - menu.items.length * 36 - 16);

  return (
    <div
      ref={ref}
      className="ctxMenu"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.items.map((item, idx) =>
        "divider" in item ? (
          <hr key={idx} />
        ) : (
          <button
            key={idx}
            disabled={item.disabled}
            className={item.danger ? "ctxDanger" : ""}
            onClick={() => {
              close();
              item.onClick();
            }}
          >
            {item.icon}
            <span>{item.label}</span>
          </button>
        ),
      )}
    </div>
  );
}
