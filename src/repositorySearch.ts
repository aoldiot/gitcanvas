export function repositoryName(path: string) {
  return (
    path
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .pop() || path
  );
}

const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

// Prefer exact, prefix and contiguous matches before ordered abbreviations.
// Include a slash in the query to explicitly search by path.
export function searchRepositories<T>(
  rows: T[],
  query: string,
  getPath: (row: T) => string,
): T[] {
  const term = normalize(query.trim());
  if (!term) return rows;
  const byPath = /[\\/]/.test(term);
  const needle = term.replace(/\\/g, "/");
  function rank(row: T) {
    const path = getPath(row);
    const name = normalize(byPath ? path : repositoryName(path)).replace(
      /\\/g,
      "/",
    );
    if (name === needle) return 0;
    if (name.startsWith(needle)) return 1;
    if (name.includes(needle)) return 2;
    if (byPath) return -1;
    let cursor = 0;
    for (const char of needle.replace(/\s/g, "")) {
      const index = name.indexOf(char, cursor);
      if (index < 0) return -1;
      cursor = index + char.length;
    }
    return 3;
  }
  return rows
    .map((row) => ({ row, score: rank(row) }))
    .filter((item) => item.score >= 0)
    .sort((a, b) => a.score - b.score)
    .map((item) => item.row);
}
