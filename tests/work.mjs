import assert from "node:assert/strict";
import { mergeLabel, invalidBranch, workFiles } from "../src/lib/workModel.ts";
import { unifiedRows, parseSideBySide } from "../src/lib/diff.ts";
assert.equal(mergeLabel("main", "feat"), "将 main 合入 feat");
assert.equal(mergeLabel("feat", "main"), "将 feat 合入 main");
for (const name of [
  "-test",
  "a..b",
  "HEAD",
  "@",
  "x y",
  "bad/",
  "bad//b",
  "x.lock",
  "z/.b",
  "x~b",
  "a[b",
  "bad\\b",
])
  assert.ok(invalidBranch(name), name);
for (const name of ["feat/login", "测试", "fix-2"])
  assert.ok(!invalidBranch(name));
const files = workFiles("MM src/base\0?? new\0A  added\0 D removed\0");
assert.deepEqual(
  files.filter((f) => f.staged).map((f) => f.path),
  ["src/base", "added"],
);
assert.deepEqual(
  files.filter((f) => f.unstaged).map((f) => f.path),
  ["src/base", "new", "removed"],
);
const cases = [
  ["@@ -0,0 +1,1 @@\n+new\n\\ No newline at end of file\n", [[undefined, 1]]],
  ["@@ -0,0 +1,0 @@\n", []],
  ["@@ -1 +0,0 @@\n-old\n", [[1, undefined]]],
  [
    "@@ -4,2 +3,2 @@\n same\n--- x\n+++ y\n@@ -20 +20 @@\n z\n",
    [
      [4, 3],
      [5, undefined],
      [undefined, 4],
      [20, 20],
    ],
  ],
];
for (const [hunk, numbers] of cases) {
  const diff = "--- a/file\n+++ b/file\n" + hunk;
  const unified = unifiedRows(diff).filter((r) => r.type !== "meta");
  assert.deepEqual(
    unified.map((r) => [r.leftNo, r.rightNo]),
    numbers,
  );
  const split = parseSideBySide(diff).filter((r) => r.kind === "line");
  for (const [i, key] of ["leftNo", "rightNo"].entries())
    assert.deepEqual(
      split.map((r) => r[key]).filter(Boolean),
      numbers.map((n) => n[i]).filter(Boolean),
    );
}
console.log(
  "Merge direction, branch validation, partial staging and diff numbering OK",
);
