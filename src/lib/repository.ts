import type { Branch, BranchStatus, Commit } from "./data";

// Share the limit across refreshes, history reads and background comparisons.
function reader(limit: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  return async function run<T>(read: () => Promise<T>) {
    if (active >= limit)
      await new Promise<void>((resolve) => queue.push(resolve));
    else active++;
    try {
      return await read();
    } finally {
      const next = queue.shift();
      if (next) next();
      else active--;
    }
  };
}

function cache<T>(capacity: number) {
  const entries = new Map<string, Promise<T>>();
  return (key: string, read: () => Promise<T>) => {
    let value = entries.get(key);
    if (value) entries.delete(key);
    else {
      value = read();
      value.catch(() => {
        if (entries.get(key) === value) entries.delete(key);
      });
    }
    entries.set(key, value);
    if (entries.size > capacity) entries.delete(entries.keys().next().value!);
    return value;
  };
}

export async function each<T>(
  items: T[],
  read: (item: T) => Promise<void>,
  live: () => boolean,
) {
  let index = 0;
  let failed = false;
  async function worker() {
    try {
      while (!failed && live() && index < items.length)
        await read(items[index++]);
    } catch (error) {
      failed = true;
      throw error;
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, items.length) }, worker));
}

export const readRepository = reader(4);

export type HistoryQuery = {
  since?: number;
  until?: number;
  limit?: number;
};

type Comparison = [number, number, BranchStatus["stats"]];

export function repositoryReads(
  history: (path: string, oid: string, query?: HistoryQuery) => Promise<Commit[]>,
  compare: (
    path: string,
    base: string,
    target: string,
  ) => Promise<Comparison>,
) {
  const run = readRepository;
  const logs = cache<Commit[]>(128);
  const counts = cache<Comparison>(2048);
  return {
    history: (path: string, oid: string, query?: HistoryQuery) => {
      const qKey = `${query?.since ?? ""}:${query?.until ?? ""}:${query?.limit ?? ""}`;
      return logs(path + "\0" + oid + "\0" + qKey, () => run(() => history(path, oid, query)));
    },
    async statuses(
      path: string,
      base: string,
      rows: Branch[],
      visible: number[],
      publish: (map: Record<string, BranchStatus>) => void,
      live: () => boolean,
    ) {
      const map: Record<string, BranchStatus> = Object.create(null);
      const priority = new Set(visible);
      const rest = rows.map((_, i) => i).filter((i) => !priority.has(i));
      const read = async (i: number) => {
        const { name, oid } = rows[i];
        const [ahead, behind, stats]: Comparison =
          oid === base
            ? [0, 0, [0, 0, 0]]
            : await counts([path, base, oid].join("\0"), () =>
                run(() => compare(path, base, oid)),
              );
        map[name] = { name, ahead, behind, stats };
      };
      for (const indices of [[...priority], rest]) {
        for (let i = 0; live() && i < indices.length; i += 32) {
          await each(indices.slice(i, i + 32), read, live);
          if (live()) publish({ ...map });
        }
      }
    },
  };
}
