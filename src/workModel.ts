export function mergeLabel(source: string, target: string) {
  return `将 ${source} 合入 ${target}`;
}

export function invalidBranch(name: string) {
  return (
    !name ||
    name === "HEAD" ||
    name === "@" ||
    name.startsWith("-") ||
    name.endsWith(".") ||
    name.includes("..") ||
    name.includes("@{") ||
    /[\x00-\x20\x7f~^:?*\[\\]/.test(name) ||
    name
      .split("/")
      .some((part) => !part || part.startsWith(".") || part.endsWith(".lock"))
  );
}

export function workFiles(files: string) {
  return files
    .split("\0")
    .filter(Boolean)
    .map((row) => {
      const untracked = row.startsWith("??");
      return {
        path: row.slice(3),
        untracked,
        staged: !untracked && row[0] !== " ",
        unstaged: row[1] !== " ",
        indexCode: row[0],
        workCode: untracked ? "U" : row[1],
      };
    });
}
