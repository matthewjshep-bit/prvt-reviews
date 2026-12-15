// luxury-tracker.test.mjs — the Luxury page's hand-picked stages, through the
// route and the JSON store (store-pg.test.mjs runs the same on Postgres).
// Names and streets are made up.
//
//   node --test luxury-tracker.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "luxury-tracker-test-"));
process.env.DATA_DIR = DIR;
delete process.env.DATABASE_URL;

const { store } = await import("./store.js");
const { default: createLuxuryRouter } = await import("./routes/luxury.js");
await store.init();
test.after(() => fs.rmSync(DIR, { recursive: true, force: true }));

const router = createLuxuryRouter({ resolveLocation: () => ({ locationId: "LX1" }) });
async function call(method, p, { query = {}, body = {} } = {}) {
  const layer = router.stack.find((l) => l.route?.path === p && l.route.methods[method]);
  let out = { code: 200, body: null };
  const res = { status(c) { out.code = c; return this; }, json(b) { out.body = b; return this; } };
  await layer.route.stack[0].handle({ query, body }, res, () => {});
  return out;
}

test("a seller marked talk to them is still marked talk to them on the next read", async () => {
  const set = await call("post", "/tracker", { body: { side: "seller", key: "c1", stage: "talk", label: { name: "Pat Owner", street: "3 Cedar Ct" } } });
  assert.equal(set.code, 200);
  assert.equal(set.body.entry.stage, "talk");
  const read = await call("get", "/tracker", { query: { side: "seller" } });
  assert.deepEqual(read.body.entries.map((e) => [e.key, e.stage, e.label.name]), [["c1", "talk", "Pat Owner"]]);
});

test("changing a stage without a name keeps the name saved before", async () => {
  await call("post", "/tracker", { body: { side: "seller", key: "c1", stage: "interested", note: "wants spring" } });
  const [e] = (await call("get", "/tracker", { query: { side: "seller" } })).body.entries;
  assert.deepEqual([e.stage, e.note, e.label.name, e.label.street], ["interested", "wants spring", "Pat Owner", "3 Cedar Ct"]);
});

test("a builder's disposition stage is kept apart from the sellers", async () => {
  await call("post", "/tracker", { body: { side: "builder", key: "entity:cedar homes", stage: "sent" } });
  const all = (await call("get", "/tracker")).body.entries;
  assert.equal(all.length, 2);
  assert.deepEqual((await call("get", "/tracker", { query: { side: "builder" } })).body.entries.map((e) => [e.key, e.stage]), [["entity:cedar homes", "sent"]]);
});

test("an unknown stage is refused and nothing is saved", async () => {
  const bad = await call("post", "/tracker", { body: { side: "builder", key: "b9", stage: "talk" } });
  assert.equal(bad.code, 400);
  assert.ok(!(await call("get", "/tracker", { query: { side: "builder" } })).body.entries.some((e) => e.key === "b9"));
});
