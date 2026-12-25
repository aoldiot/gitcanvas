import assert from "node:assert/strict";
import { each, repositoryReads } from "../src/lib/repository.ts";

for (const count of [10, 100, 500]) {
  const rows = Array.from({ length: count }, (_, i) => ({
    name: "b" + i,
    oid: String(i % 25),
  }));
  const calls = [];
  let active = 0,
    peak = 0;
  const read = async (...args) => {
    calls.push(args);
    peak = Math.max(peak, ++active);
    await new Promise((resolve) => setImmediate(resolve));
    active--;
    return [1, 2, [19, 31, 29]];
  };
  const reads = repositoryReads(read, read);
  const frames = [];
  const compare = () =>
    reads.statuses(
      "r",
      "0",
      rows,
      [0, count - 1],
      (map) => frames.push(map),
      () => true,
    );
  await compare();
  assert.deepEqual(Object.keys(frames[0]), ["b0", "b" + (count - 1)]);
  assert.equal(Object.keys(frames.at(-1)).length, count);
  assert.equal(frames.at(-1).b0.ahead, 0);
  assert.deepEqual(frames.at(-1).b0.stats, [0, 0, 0]);
  assert.deepEqual(frames.at(-1).b1.stats, [19, 31, 29]);
  assert.equal(calls.length, Math.min(count, 25) - 1);
  await compare();
  assert.equal(calls.length, Math.min(count, 25) - 1);
  calls.length = 0;
  await each(
    rows,
    (row) => reads.history("r", row.oid),
    () => true,
  );
  assert.equal(calls.length, Math.min(count, 25));
  await Promise.all(
    Array.from({ length: 16 }, () => reads.history("other", "0")),
  );
  assert.equal(calls.length, Math.min(count, 25) + 1);
  assert.equal(peak, 4);
  let live = true;
  await reads.statuses(
    "r",
    "new",
    rows,
    [1],
    () => {
      live = false;
    },
    () => live,
  );
  assert.deepEqual(calls.at(-1), ["r", "new", "1"]);
}

let attempts = 0;
const reads = repositoryReads(
  async () => {
    if (++attempts === 1) throw Error("read failed");
    return [];
  },
  async () => [0, 0],
);
await assert.rejects(reads.history("r", "a"), /read failed/);
assert.deepEqual(await reads.history("r", "a"), []);
assert.equal(attempts, 2);
console.log(
  "Repository priority, bounded concurrency, reuse, cancellation and retry OK",
);

const { searchRepositories } = await import("../src/lib/repositorySearch.ts");
const paths = ["/ips/foo", "/a/I-P-Service", "/a/web-ips", "/b/IPS-agent", "/a/ips", "/b/ips", "C:\\work\\智序工作台"];
const find = query => searchRepositories(paths, query, path => path);
assert.deepEqual(find(" Ips "), [paths[4], paths[5], paths[3], paths[2], paths[1]]);
assert.deepEqual(find("智台"), [paths[6]]);
assert.deepEqual(find("work/智"), [paths[6]]);
assert.deepEqual(find("spi"), []);
assert.deepEqual(find("  "), paths);
console.log("Repository name ranking, abbreviations and explicit path filters OK");
