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

test("a builder marked sent a lot is still marked on the next read, and a later change keeps the saved name", async () => {
  const set = await call("post", "/tracker", { body: { side: "builder", key: "entity:cedar homes", stage: "sent", label: { name: "Cedar Homes", street: "Medina" } } });
  assert.equal(set.code, 200);
  await call("post", "/tracker", { body: { side: "builder", key: "entity:cedar homes", stage: "working", note: "likes 3 Cedar" } });
  const [e] = (await call("get", "/tracker", { query: { side: "builder" } })).body.entries;
  assert.deepEqual([e.key, e.stage, e.note, e.label.name], ["entity:cedar homes", "working", "likes 3 Cedar", "Cedar Homes"]);
});

test("sellers are not kept here: they have their own timeline", async () => {
  assert.equal((await call("post", "/tracker", { body: { side: "seller", key: "c1", stage: "new" } })).code, 400);
});

test("an unknown stage is refused and nothing is saved", async () => {
  const bad = await call("post", "/tracker", { body: { side: "builder", key: "b9", stage: "talk" } });
  assert.equal(bad.code, 400);
  assert.ok(!(await call("get", "/tracker", { query: { side: "builder" } })).body.entries.some((e) => e.key === "b9"));
});
