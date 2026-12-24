import { Tag } from "lucide-react";
import { ago, type Branch, type Commit } from "./data";
import type { RemoteBranch } from "./Remote";

function formatSmartTime(unixSec: number) {
  const d = new Date(unixSec * 1000);
  const now = new Date();
  const diffMin = Math.floor((now.getTime() - d.getTime()) / 60000);
  if (diffMin < 60) return ago(unixSec);
  const hhmm = d.toLocaleTimeString("sv-SE").slice(0, 5);
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) return `今天 ${hhmm}`;
  const yest = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const isYest =
    d.getFullYear() === yest.getFullYear() &&
    d.getMonth() === yest.getMonth() &&
    d.getDate() === yest.getDate();
  if (isYest) return `昨天 ${hhmm}`;
  return d.toLocaleString("sv-SE").slice(5, 16);
}

export function HistoryView({
  log,
  activeOid,
  rows,
  remoteBranches,
  filterMatched,
  onSelect,
}: {
  log: Commit[];
  activeOid?: string;
  rows: Branch[];
  remoteBranches: RemoteBranch[];
  filterMatched?: Set<string> | null;
  onSelect: (index: number) => void;
}) {
  const localByOid = new Map<string, Branch[]>();
  for (const r of rows) {
    const list = localByOid.get(r.oid) ?? [];
    list.push(r);
    localByOid.set(r.oid, list);
  }
  const remoteByOid = new Map<string, RemoteBranch[]>();
  for (const rb of remoteBranches) {
    const list = remoteByOid.get(rb.oid) ?? [];
    list.push(rb);
    remoteByOid.set(rb.oid, list);
  }

  const visible = log
    .map((commit, index) => ({ commit, index }))
    .filter(({ commit }) => !filterMatched || filterMatched.has(commit.oid));

  return (
    <div className="gitLogTable">
      {visible.length ? (
        visible.map(({ commit, index }, pos) => {
          const locals = localByOid.get(commit.oid) ?? [];
          const remotes = remoteByOid.get(commit.oid) ?? [];
          const isCurrent = commit.oid === activeOid;
          return (
            <button
              key={commit.oid}
              type="button"
              className={"gitLogRow " + (isCurrent ? "current" : "")}
              onClick={() => onSelect(index)}
              title={`${commit.title}\n${commit.oid} · ${commit.author}`}
            >
              <span className="glAuthor">{commit.author}</span>
              <span className="glTime">{formatSmartTime(commit.time)}</span>
              <span className="glGraph" aria-hidden="true">
                {pos > 0 && <i className="glLineTop" />}
                <b className="glDot" />
                {pos < visible.length - 1 && <i className="glLineBot" />}
              </span>
              <span className="glTitle">{commit.title}</span>
              <span className="glRefs">
                {locals.map((b) => (
                  <span
                    key={"l:" + b.name}
                    className={"glRef " + (b.head ? "head" : "local")}
                  >
                    <Tag size={11} />
                    {b.name}
                  </span>
                ))}
                {remotes.map((rb) => (
                  <span key={"r:" + rb.full} className="glRef remote">
                    <Tag size={11} />
                    {rb.full}
                  </span>
                ))}
              </span>
            </button>
          );
        })
      ) : (
        <p className="emptyDiff" style={{ padding: 20 }}>
          没有匹配的提交记录
        </p>
      )}
    </div>
  );
}
