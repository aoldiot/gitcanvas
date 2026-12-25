import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { layout } from "../src/lib/tree.ts";
import { parse } from "../src/lib/data.ts";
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
  writeFileSync(join(cwd, "picked.txt"), "actual change");
  git("add", "picked.txt");
  git("commit", "-qm", "shared-cherry-pick");
  const original = git("rev-parse", "HEAD");
  commit("main-extra-2");
  git("switch", "-q", "uat");
  git("cherry-pick", original);
  const mainCp = log("main");
  const uatCp = log("uat");
  const patches = Object.fromEntries(execFileSync("git", ["patch-id", "--verbatim"], {
    cwd, encoding: "utf8", input: git("log", "--no-walk", "-p", "--format=commit %H", original, "uat") + "\n",
  }).trim().split("\n").map(line => line.split(" ").reverse()));
  const cpTree = layout([0, 1], [mainCp, uatCp], { baseIndex: 0, patches });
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
    patches: {a_cp4:"middle", b4:"middle", a1:"top", b1:"top", a2:"base", b2:"base"},
  });
  const na4 = cmpTree.nodes.get("0:a_cp4");
  const nb4 = cmpTree.nodes.get("1:b4");
  const na1 = cmpTree.nodes.get("0:a1");
  const na2 = cmpTree.nodes.get("0:a2");
  assert.equal(na4.y, nb4.y);
  assert.ok(na1.y < na4.y && na4.y < na2.y);

  // Short-title (1-char) cherry-pick commits align only with matching patches.
  const shortA = [
    { oid: "s_a2", title: "2", author: "u", time: 200, parents: "s_a1" },
    { oid: "s_a1", title: "1", author: "u", time: 100, parents: "" },
  ];
  const shortB = [
    { oid: "s_b1", title: "1", author: "u", time: 100, parents: "" },
  ];
  const shortTree = layout([0, 1], [shortA, shortB], {
    patches: {s_a1:"p1", s_b1:"p1"},
    baseIndex: 0,
    alignMode: "compare",
  });
  assert.equal(shortTree.nodes.get("0:s_a1").y, shortTree.nodes.get("1:s_b1").y);
  assert.ok(shortTree.alignedOids.has("s_a1"));
  assert.ok(shortTree.alignedOids.has("s_b1"));
  for (const title of ["修", "同名提交"]) {
    const older = { ...shortA[1], title };
    const newer = { ...older, oid: "newer", parents: older.oid };
    const unrelated = { ...older, oid: "other" };
    for (const alignMode of ["compare", "topo"]) {
      const history = [[newer, older], [unrelated]];
      for (const patches of [{}, {newer:"a", s_a1:"b", other:"c"}, {newer:"x", s_a1:"x", other:"x"}]) {
        const t = layout([0,1], history, {alignMode, baseIndex:0, patches});
        assert.equal(t.nodes.size, 3);
        assert.equal(t.alignedOids.size, 0);
        if (alignMode === "topo") {
          assert.ok(t.nodes.get("newer").y < t.nodes.get(older.oid).y);
        }
      }
      const shared = layout([0,1], [[newer,older],[older]], {alignMode, baseIndex:0});
      assert.equal(shared.nodes.size, alignMode === "compare" ? 3 : 2);
      if (alignMode === "topo") assert.ok(shared.nodes.get("newer").y < shared.nodes.get(older.oid).y);
    }
  }
  console.log("Git merge, shared history, cherry-pick & compare alignment OK");
} finally {
  rmSync(cwd, { recursive: true });
}

const { selectedCommits, fitView } = await import("../src/lib/tree.ts");
const lanes = Array.from({length: 100}, (_, lane)=>Array.from({length:60},(_,i)=>({
  oid:lane+"-"+i,parents:i===59?"":lane+"-"+(i+1),time:100-i,title:"shared title",author:"test"
})));
const order=lanes.map((_,i)=>i);
for(const alignMode of ["topo","compare"]) {
  const start=performance.now();
  const tree=layout(order,lanes,{alignMode,baseIndex:32});
  assert.equal(tree.nodes.size,6000);
  const id=(lane,i)=>(alignMode==="compare"?lane+":":"")+lane+"-"+i;
  const ids=new Set([id(3,0),id(3,42),id(3,5)]);
  const before=[...ids];
  for(let i=0;i<2;i++) {
    const preview=selectedCommits(ids,tree.nodes,lanes);
    assert.equal(preview.sourceLane,3);
    assert.deepEqual(preview.commits.map(c=>c.oid),["3-42","3-5","3-0"]);
    assert.deepEqual([...ids],before);
  }
  assert.equal(selectedCommits(new Set([...ids,id(4,0)]),tree.nodes,lanes),null);
  const fit=fitView(780,540,tree,true);
  assert.ok(fit.x+tree.width*fit.z<=780 && fit.y+tree.height*fit.z<=540);
  console.log(alignMode, "6000 nodes, fit and selection OK",Math.round(performance.now()-start),"ms");
}
