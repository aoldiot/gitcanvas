export type Commit = {
  oid: string;
  title: string;
  author: string;
  time: number;
  parents: string;
};
export type Branch = Commit & { name: string; head: boolean };
export type BranchStatus = { name: string; ahead: number; behind: number };
export type BranchDiff = {
  base: string;
  target: string;
  ahead: number;
  behind: number;
  extra: Commit[];
  missing: Commit[];
};
export const colors = ["#8b7aff", "#389afc", "#f49b46", "#20bc93", "#df77bc"];
const records = [
  ["main", "d07c1ab", "发布工作台 v2.4.0", "Alex Chen", 42, 5],
  ["develop", "c36be8a", "优化画布缩放体验", "Mia Wang", 15, 6],
  ["hotfix/session", "3a82ff0", "修复会话过期问题", "Leo Lin", 33, 11],
  ["feat/search", "e935c2d", "支持关键词高亮", "Alex Chen", 26, 12],
  ["feat/sidebar", "14f8de2", "新增侧栏折叠动画", "Mia Wang", 68, 13],
  ["", "dac231e", "更新版本发布说明", "Alex Chen", 181, 8],
  ["", "bf61b95", "调整节点吸附距离", "Leo Lin", 120, 7],
  ["", "9b0a72f", "统一工具栏图标尺寸", "Mia Wang", 149, 5],
  ["", "0a354bc", "完善快捷键设置", "Mia Wang", 345, 9],
  ["", "beef341", "优化大文件加载速度", "Leo Lin", 1467, 10],
  ["", "7eaab2c", "添加深色主题支持", "Alex Chen", 3050, -1],
  ["", "d743aae", "更新令牌校验", "Leo Lin", 100, 5],
  ["", "f9e3810", "添加搜索筛选", "Alex Chen", 86, 6],
  ["", "3a86ddf", "重构导航组件", "Mia Wang", 115, 7],
] as const;
export const demo: Branch[] = records.map(
  ([name, oid, title, author, min, parent], i) => ({
    name,
    oid,
    title,
    author,
    time: Date.now() / 1000 - min * 60,
    head: i === 0,
    parents: parent < 0 ? "" : records.at(parent)![1],
  }),
);

export function sampleLog(b: Commit) {
  const list: Commit[] = [];
  let c: Commit | undefined = b;
  while (c) {
    list.push(c);
    const p: string = c.parents;
    c = demo.find((x) => x.oid === p);
  }
  return list;
}
export function defaultBase(rows: Branch[]) {
  return (
    rows.find((r) => r.name === "main" || r.name === "master")?.name ??
    rows.find((r) => r.head)?.name ??
    rows[0]?.name ??
    ""
  );
}
export function diffDemo(
  rows: Branch[],
  baseName: string,
  targetName: string,
): BranchDiff {
  const base = rows.find((r) => r.name === baseName);
  const target = rows.find((r) => r.name === targetName);
  if (!base || !target || base.name === target.name) {
    return {
      base: baseName,
      target: targetName,
      ahead: 0,
      behind: 0,
      extra: [],
      missing: [],
    };
  }
  const baseLog = sampleLog(base);
  const targetLog = sampleLog(target);
  const baseSet = new Set(baseLog.map((c) => c.oid));
  const targetSet = new Set(targetLog.map((c) => c.oid));
  const extra = targetLog.filter((c) => !baseSet.has(c.oid));
  const missing = baseLog.filter((c) => !targetSet.has(c.oid));
  return {
    base: baseName,
    target: targetName,
    ahead: extra.length,
    behind: missing.length,
    extra,
    missing,
  };
}
export function compareDemo(
  rows: Branch[],
  baseName: string,
): Record<string, BranchStatus> {
  const map: Record<string, BranchStatus> = {};
  for (const r of rows) {
    const d = diffDemo(rows, baseName, r.name);
    map[r.name] = { name: r.name, ahead: d.ahead, behind: d.behind };
  }
  return map;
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
