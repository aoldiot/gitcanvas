import assert from "node:assert/strict";
import { minimapAxis } from "../src/lib/minimap.ts";

const x = minimapAxis(-20, 488, 240, 750, -600, 1);
const y = minimapAxis(-20, 30000, 156, 720, -2500, 1);
assert.ok(x.project(242) - x.project(18) > 30);
assert.ok(x.project(448) < x.start);
assert.ok(y.length < 4);
assert.ok(y.project(2400) < y.start);
assert.ok(y.project(3300) > y.start + y.length);

for (const zoom of [0.03, 0.5, 1, 2]) {
  const axis = minimapAxis(-20, 488, 240, 750, 1200, zoom);
  assert.ok(axis.start < 0);
  assert.ok(Math.abs(axis.unproject(axis.start) * zoom + 1200) < 1e-8);
  assert.ok(Math.abs(axis.unproject(axis.start + axis.length) * zoom + 1200 - 750) < 1e-8);
}
