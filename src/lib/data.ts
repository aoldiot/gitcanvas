export type Commit = {
  oid: string;
  title: string;
  author: string;
  time: number;
  parents: string;
};
export type Branch = Commit & { name: string; head: boolean };
export type FileStats = [files: number, added: number, removed: number];
export type BranchStatus = { name: string; ahead: number; behind: number; stats: FileStats | null };
export type BranchDiff = {
  base: string;
  target: string;
  ahead: number;
  behind: number;
  extra: Commit[];
  missing: Commit[];
  files: number;
  equivalent: string[] | null;
  applied?: string[];
};
export const colors = ["#8b7aff", "#389afc", "#f49b46", "#20bc93", "#df77bc"];

export function defaultBase(rows: Branch[]) {
  return (
    rows.find((r) => r.name === "main" || r.name === "master")?.name ??
    rows.find((r) => r.head)?.name ??
    rows[0]?.name ??
    ""
  );
}
export function parse(line: string): Commit {
  const [oid, title, author, time, parents] = line.split("\0");
  return { oid, title, author, time: Number(time), parents };
}
export function ago(time: number) {
  const m = Math.floor((Date.now() / 1000 - time) / 60);
  return m < 1
    ? "刚刚"
    : m < 60
      ? m + " 分钟前"
      : m < 1440
        ? Math.floor(m / 60) + " 小时前"
        : m < 10080
          ? Math.floor(m / 1440) + " 天前"
          : new Date(time * 1000).toLocaleDateString();
}
