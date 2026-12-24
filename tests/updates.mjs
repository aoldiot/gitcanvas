import assert from "node:assert/strict";
import { invoke, restartWhenIdle } from "../src/gitInvoke.ts";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

const { version } = JSON.parse(readFileSync("package.json"));
const check = (tag) =>
  spawnSync(process.execPath, ["scripts/release.mjs", "check", tag]).status;
assert.equal(check("v" + version), 0);
assert.notEqual(check("v9.9.9-invalid"), 0);

let finish;
globalThis.window = {
  __TAURI_INTERNALS__: {
    invoke: () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  },
};
const pending = invoke("push_branch");
await assert.rejects(
  restartWhenIdle(async () => assert.fail()),
  /Git 操作/,
);
finish();
await pending;
await assert.rejects(
  restartWhenIdle(async () => {
    throw Error("failed");
  }),
  /failed/,
);
await restartWhenIdle(async () => {});
await assert.rejects(invoke("edit_work"), /重启/);
