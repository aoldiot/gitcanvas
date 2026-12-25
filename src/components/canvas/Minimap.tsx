import { useMemo, useRef } from "react";
import { Minus } from "lucide-react";
import { minimapAxis } from "../../lib/minimap";
import { colors } from "../../lib/data";
import { pitch, type layout, type Node } from "../../lib/tree";

type View = { x: number; y: number; z: number };
export function Minimap({
  tree,
  headers,
  order,
  boardSize,
  v,
  view,
  active,
  pickedIds,
  close,
}: {
  tree: ReturnType<typeof layout>;
  headers: Map<number, number>;
  order: number[];
  boardSize: { w: number; h: number };
  v: View;
  view: React.Dispatch<React.SetStateAction<View>>;
  active?: string;
  pickedIds: Set<string>;
  close: () => void;
}) {
  const miniDrag = useRef(false);
  const MW = 116;
  const MH = 149;
  const headerVals = [...headers.values()];
  // Allow for the cards to the right of each rail so the initial view fits.
  const minX = 18 - pitch / 4;
  const maxX = tree.width - minX;
  const minY = Math.min(0, ...(headerVals.length ? headerVals : [0])) - 20;
  const maxY = Math.max(tree.height + 60, 320);
  const horizontal = minimapAxis(minX, maxX, MW, boardSize.w, v.x, v.z);
  const vertical = minimapAxis(minY, maxY, MH, boardSize.h, v.y, v.z);
  const toX = horizontal.project;
  const toY = vertical.project;
  const panFromEvent = (e: React.PointerEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const wx = horizontal.unproject(mx);
    const wy = vertical.unproject(my);
    view((o) => ({
      ...o,
      x: Math.round(boardSize.w / 2 - wx * o.z),
      y: Math.round(boardSize.h / 2 - wy * o.z),
    }));
  };
  // Sample dense histories by projected row, preserving branch ends and junctions.
  const { rows, links, ends, selected } = useMemo(() => {
    const rows = new Map<string, Node>();
    const links = new Map<string, [Node, Node]>();
    const ends = new Map<number, number>();
    const selected: Node[] = [];
    for (const n of tree.nodes.values()) {
      const key = n.lane + "/" + Math.round((n.y * vertical.scale) / 11);
      ends.set(n.lane, Math.max(ends.get(n.lane) ?? n.y, n.y));
      if (!rows.has(key)) rows.set(key, n);
      if (pickedIds.has(n.id) || active === n.commit.oid) selected.push(n);
      for (const p of tree.parents(n)) {
        if (p.lane === n.lane) continue;
        links.set(key + "/" + p.lane, [n, p]);
        rows.set(key, n);
      }
    }
    return {
      rows: [...rows.values()],
      links: [...links.values()],
      ends,
      selected,
    };
  }, [tree, vertical.scale, pickedIds, active]);
  return (
    <div className="minimap">
      <button
        className="minimapClose"
        type="button"
        title="收起分支概览"
        onClick={close}
      >
        <Minus size={12} />
      </button>
      <svg
        width={MW}
        height={MH}
        className="minimapSvg"
        aria-label="分支概览，点击或拖动定位"
        onPointerDown={(e) => {
          e.stopPropagation();
          miniDrag.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          panFromEvent(e);
        }}
        onPointerMove={(e) => {
          if (!miniDrag.current) return;
          e.stopPropagation();
          panFromEvent(e);
        }}
        onPointerUp={(e) => {
          miniDrag.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
        onLostPointerCapture={() => {
          miniDrag.current = false;
        }}
      >
        <rect
          className="minimapViewport"
          style={
            vertical.length < 8
              ? { stroke: "none", fill: "var(--accent)", fillOpacity: 0.24 }
              : undefined
          }
          x={horizontal.start}
          y={vertical.start}
          width={horizontal.length}
          height={vertical.length}
          rx={Math.min(3, vertical.length / 4)}
        />
        {vertical.length < 8 &&
          horizontal.start < MW &&
          horizontal.start + horizontal.length > 0 && (
            <path
              d={`M2 ${vertical.start + vertical.length / 2 - 3} l5 3 -5 3 Z`}
              fill="var(--accent)"
            />
          )}
        {links.map(([n, p]) => {
          const mid = toY((n.y + p.y) / 2);
          return (
            <path
              key={n.id + "-" + p.id}
              d={`M${toX(n.x)} ${toY(n.y)} C${toX(n.x)} ${mid} ${toX(p.x)} ${mid} ${toX(p.x)} ${toY(p.y)}`}
              fill="none"
              stroke={colors[p.lane % 5]}
              strokeOpacity={0.72}
              strokeWidth={1.5}
            />
          );
        })}
        {order.map((lane, col) => {
          const x = toX(col * pitch + 18);
          const y = toY(headers.get(lane) ?? 30);
          const tip = tree.tipNode.get(lane);
          const color = colors[lane % colors.length];
          const end = ends.get(lane);
          return (
            <g key={lane} fill={color}>
              {end !== undefined && (
                <line
                  x1={x}
                  x2={x}
                  y1={y}
                  y2={toY(end)}
                  stroke={color}
                  strokeWidth={1.6}
                />
              )}
              {tip && tip.lane !== lane && (
                <path
                  d={`M${x} ${y} L${toX(tip.x)} ${toY(tip.y)}`}
                  stroke={color}
                  strokeWidth={1.4}
                />
              )}
              <circle
                cx={x}
                cy={y}
                r={3.4}
                stroke="var(--panel)"
                strokeWidth={1}
              />
            </g>
          );
        })}
        {rows.map((n) => {
          const y = toY(n.y);
          if (y - toY(headers.get(n.lane) ?? 30) < 6) return null;
          return (
            <circle
              key={n.id}
              cx={toX(n.x)}
              cy={y}
              r={2.25}
              fill={colors[n.lane % colors.length]}
              stroke="var(--panel)"
              strokeWidth={0.8}
            />
          );
        })}
        {selected.map((n) => (
          <circle
            key={n.id}
            cx={toX(n.x)}
            cy={toY(n.y)}
            r={3.6}
            fill={colors[n.lane % 5]}
            stroke="var(--panel)"
            strokeWidth={1}
          />
        ))}
      </svg>
    </div>
  );
}
