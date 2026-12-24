import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { layout } from "../src/tree.ts";
import { parse } from "../src/data.ts";
const cwd = mkdtempSync(join(tmpdir(), "gitcanvas-"));
const git = (...args) =>
  execFileSync(
    "git",
    [
      "-c",
      "user.name=test",
      "-c",
      "user.email=test@example.org",
      "-c",
      "commit.gpgsign=false",
      ...args,
    ],
    { cwd, encoding: "utf8" },
  ).trimEnd();
const commit = (title) => git("commit", "--allow-empty", "-qm", title);
const log = (ref) =>
  git(
    "log",
    "--topo-order",
    "-60",
    "--format=%H%x00%s%x00%an%x00%at%x00%P",
    ref,
  )
    .split("\n")
    .map(parse);
try {
  git("init", "-qb", "main");
  commit("root");
  git("switch", "-qc", "topic");
  commit("topic");
  git("switch", "-q", "main");
  commit("main");
  git("merge", "--no-ff", "-qm", "merge", "topic");
  const main = log("main"),
    topic = log("topic");
  git("branch", "-d", "topic");
  for (const order of [[0], [0, 1], [1, 0], [0, 1, 2]]) {
    const tree = layout(order, [main, topic, main]);
    assert.equal(tree.nodes.size, 4);
    const merge = tree.nodes.get(main[0].oid);
    assert.equal(tree.parents(merge).length, 2);
    assert.notEqual(...tree.parents(merge).map((p) => p.x));
    for (const n of tree.nodes.values())
      for (const p of tree.parents(n)) assert.ok(p.y > n.y);
    if (order.includes(0) && order.includes(1)) {
      // main merged topic -> main header is strictly above topic header
      assert.ok(tree.headers.get(0) < tree.headers.get(1));
    }
    if (order.includes(0) && order.includes(2)) {
      // duplicate ref on same commit -> headers sit on the exact same horizontal line
      assert.equal(tree.headers.get(0), tree.headers.get(2));
    }
  }
  // Diverged branch with more commits rises strictly above main
  git("switch", "-qc", "uat");
  commit("uat-1");
  commit("uat-2");
  const uat = log("uat");
  const aligned = layout([0, 1], [main, uat]);
  assert.ok(aligned.headers.get(1) < aligned.headers.get(0));
  assert.ok(aligned.nodes.get(uat[0].oid).y < aligned.nodes.get(main[0].oid).y);

  // Cherry-picked commits with different SHAs align on the exact same Y row
  git("switch", "-q", "main");
  commit("main-extra-1");
  commit("shared-cherry-pick");
  commit("main-extra-2");
  git("switch", "-q", "uat");
  commit("shared-cherry-pick");
  const mainCp = log("main");
  const uatCp = log("uat");
  const cpTree = layout([0, 1], [mainCp, uatCp], { baseIndex: 0 });
  const mShared = mainCp.find((c) => c.title === "shared-cherry-pick");
  const uShared = uatCp.find((c) => c.title === "shared-cherry-pick");
  assert.notEqual(mShared.oid, uShared.oid);
  assert.equal(cpTree.nodes.get(mShared.oid).y, cpTree.nodes.get(uShared.oid).y);
  assert.ok(cpTree.alignedOids.has(mShared.oid));
  assert.ok(cpTree.alignedOids.has(uShared.oid));
  // Out-of-order cherry-pick in branch-comparison mode stays aligned on original row!
  const fakeA = [
    { oid: "a_cp4", title: "feat: middle-commit", author: "u", time: 70, parents: "a1" },
    { oid: "a1", title: "feat: top-commit", author: "u", time: 100, parents: "a2" },
    { oid: "a2", title: "feat: base-commit", author: "u", time: 50, parents: "" },
  ];
  const fakeB = [
    { oid: "b1", title: "feat: top-commit", author: "u", time: 100, parents: "b4" },
    { oid: "b4", title: "feat: middle-commit", author: "u", time: 70, parents: "b2" },
    { oid: "b2", title: "feat: base-commit", author: "u", time: 50, parents: "" },
  ];
  const cmpTree = layout([0, 1], [fakeA, fakeB], {
    baseIndex: 0,
    alignMode: "compare",
  });
  const na4 = cmpTree.nodes.get("0:a_cp4");
  const nb4 = cmpTree.nodes.get("1:b4");
  const na1 = cmpTree.nodes.get("0:a1");
  const na2 = cmpTree.nodes.get("0:a2");
  assert.equal(na4.y, nb4.y);
  assert.ok(na1.y < na4.y && na4.y < na2.y);

  // Short-title (1-char) cherry-pick commits with same author+time also align!
  const shortA = [
    { oid: "s_a2", title: "2", author: "u", time: 200, parents: "s_a1" },
    { oid: "s_a1", title: "1", author: "u", time: 100, parents: "" },
  ];
  const shortB = [
    { oid: "s_b1", title: "1", author: "u", time: 100, parents: "" },
  ];
  const shortTree = layout([0, 1], [shortA, shortB], {
    baseIndex: 0,
    alignMode: "compare",
  });
  assert.equal(shortTree.nodes.get("0:s_a1").y, shortTree.nodes.get("1:s_b1").y);
  assert.ok(shortTree.alignedOids.has("s_a1"));
  assert.ok(shortTree.alignedOids.has("s_b1"));
  console.log("Git merge, shared history, cherry-pick & compare alignment OK");
} finally {
  rmSync(cwd, { recursive: true });
}
