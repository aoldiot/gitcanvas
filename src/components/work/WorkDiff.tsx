import { useState, useRef, useMemo, useLayoutEffect } from "react";
import { parseSideBySide, unifiedRows } from "../../lib/diff";

const height = 21;
export function WorkDiff({
  text,
  staged,
  labels,
  split,
  pending,
  onEdit,
}: {
  onEdit?:(line:number)=>void;
  pending: boolean;
  text: string;
  staged: boolean;
  labels?: [string, string];
  split: boolean;
}) {
  const [ratio, setRatio] = useState(50);
  const [first, setFirst] = useState(0);
  const [count, setCount] = useState(80);
  const panes = useRef<(HTMLDivElement | null)[]>([]);
  const rows = useMemo(
    () => (split ? parseSideBySide(text) : unifiedRows(text)),
    [text, split],
  );
  useLayoutEffect(() => {
    const el = panes.current[0]!;
    const observer = new ResizeObserver(() =>
      setCount(Math.ceil(el.clientHeight / height) + 32),
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [split]);
  const start = Math.min(first, Math.max(0, rows.length - count));
  const visible = rows.slice(start, start + count);
  const columns = split ? `${ratio}% minmax(0,1fr)` : "minmax(0,1fr)";
  return (
    <>
      {split && (
        <div className="workDiffHead" style={{ gridTemplateColumns: columns }}>
          <span>{labels?.[0] ?? (staged ? "HEAD" : "暂存区")}</span>
          <span>{labels?.[1] ?? (staged ? "暂存区" : "工作区")}</span>
          <input
            type="range"
            aria-label="调整并排栏宽"
            title="调整并排栏宽"
            min={20}
            max={80}
            value={ratio}
            onChange={(e) => setRatio(+e.target.value)}
          />
        </div>
      )}
      <div
        className="workPanes"
        style={{
          gridTemplateColumns: columns,
          visibility: pending ? "hidden" : "visible",
        }}
      >
        {(split ? [0, 1] : [0]).map((side) => (
          <div
            key={side}
            className="workPane"
            ref={(el) => {
              panes.current[side] = el;
            }}
            onScroll={(e) => {
              const top = e.currentTarget.scrollTop;
              const other = panes.current[1 - side];
              if (other && other.scrollTop !== top) other.scrollTop = top;
              setFirst(Math.max(0, Math.floor(top / height) - 16));
            }}
          >
            <div
              style={{
                height: rows.length * height,
                paddingTop: start * height,
              }}
            >
              {visible.map((row, i) => {
                if ("kind" in row && row.kind === "hunk")
                  return (
                    <div className="workCode diffHunk" key={start + i}>
                      {row.text}
                    </div>
                  );
                const type =
                  "kind" in row
                    ? side
                      ? row.rightType
                      : row.leftType
                    : row.type;
                const code =
                  "kind" in row
                    ? side
                      ? row.rightText
                      : row.leftText
                    : row.text;
                return (
                  <div
                    onDoubleClick={()=>onEdit?.(row.rightNo ?? row.leftNo ?? 1)}
                    key={start + i}
                    className={
                      "workCode " +
                      (type === "add"
                        ? "diffAdd"
                        : type === "del"
                          ? "diffDel"
                          : type === "meta"
                            ? "diffHunk"
                            : "")
                    }
                  >
                    <span className="lineNos">
                      {(!split || !side) && <b>{row.leftNo}</b>}
                      {(!split || !!side) && <b>{row.rightNo}</b>}
                    </span>
                    {code}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </div>
    </>
  );
}
