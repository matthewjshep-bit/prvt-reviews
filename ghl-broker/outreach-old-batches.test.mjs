// outreach-old-batches.test.mjs — the hand-made Aug/Sep batches (2026-10-14).
//
// Before the autopilot had its own "Autopilot · King, WA" batches, pulls were
// made by hand into "King County, WA · Aug 6" and friends. 548 agents with a
// phone, never texted and not in GHL, sat only there: the daily pick read the
// autopilot batch alone. The first text names a listing, so an old row only
// goes when its listing is still a current one.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { after } from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "outreach-old-batches-test-"));
after(() => fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }));

const { store } = await import("./store.js");
const {
  startOutreachSweep, _resetJobs, batchMarket, rowCounty, oldBatchesFor, splitCurrent, OLD_BATCH_FRESH_DAYS,
} = await import("./outreach-sweep.js");

const settle = () => new Promise((r) => setTimeout(r, 20));
const now = Date.parse("2026-10-14T17:05:00Z");
const daysAgo = (d) => new Date(now - d * 86400000).toISOString();
const king = { county: "King", state: "WA" };

let n = 0;
// An invented agent, a listing in King, picked by the rules the sweep runs today.
const agent = (k, { lastSeen = daysAgo(60), hook = {}, doc = {} } = {}) => ({
  agentKey: k, status: "new", contactId: null, lastSeen,
  doc: { name: k, phone: `20655501${String(++n).padStart(2, "0")}`, distressedCount: 1, distressRule: "cut-or-old", listingCount: 1, ghl: {},
    hook: { listingKey: `NWMLS:${k}`, address: `${100 + n} Fixer Ave S, Kent, WA 98032`, price: 450000, score: 50, priceCut: true, propertyType: "Single Family", ...hook },
    ...doc },
});

// A sweep store with named batches. `others` are rows the pick can't reach
// (already failing the rules, say) that still say when a pull last saw the agent.
const sweepStore = (batches, rowsByBatch, others = []) => ({
  cursors: new Map(),
  batches,
  async listOutreachBatches() { return this.batches; },
  async createOutreachBatch(_l, { name }) { const b = { id: `b-${name}`, name, createdAt: daysAgo(0) }; this.batches.push(b); return b; },
  async listOutreachPickable(_l, { batchId }) { return rowsByBatch[batchId] || []; },
  async listOutreachAgentsSeen(_l, { agentKeys }) {
    const all = [...Object.entries(rowsByBatch).flatMap(([batchId, rows]) => rows.map((r) => ({ ...r, batchId }))), ...others];
    return all.filter((r) => agentKeys.includes(r.agentKey)).map(({ agentKey, batchId, lastSeen }) => ({ agentKey, batchId, lastSeen }));
  },
  async listOutreachPulls() { return []; },
  async getJobCursor(l, k) { return this.cursors.get(`${l}|${k}`) || null; },
  async setJobCursor(l, k, v) { this.cursors.set(`${l}|${k}`, v); return v; },
});
const autoKing = { id: "b-auto-king", name: "Autopilot · King, WA", createdAt: "2026-09-14T17:36:48Z" };
const aug6 = { id: "b-aug6", name: "King County, WA · Aug 6", createdAt: "2026-08-06T21:23:04Z" };
const sep2 = { id: "b-sep2", name: "King County, WA · Sep 2", createdAt: "2026-09-02T17:37:03Z" };
const spokane = { id: "b-spokane", name: "Spokane County, WA · Sep 3", createdAt: "2026-09-03T19:48:12Z" };
const pierceAug = { id: "b-pierce-aug", name: "Pierce County, WA · Aug 28", createdAt: "2026-08-28T22:46:23Z" };
const loose = { id: "b-loose", name: "New batch · Aug 5-1133", createdAt: "2026-08-05T18:33:53Z" };

const pull = (autoBatchId = autoKing.id) => async () => ({ batchId: autoBatchId, warnings: [], nextOffset: 0, totalCount: 10, requestsUsed: 1 });
const madeAll = (calls) => async (a) => {
  calls.push(a);
  const keys = a.agentKeys.slice(0, a.createLimit || a.agentKeys.length);
  return { imported: keys.length, results: keys.map((k) => ({ agentKey: k, ok: true, action: "created", contactId: `c-${k}` })) };
};
const saved = (extra = {}) => ({ outreachAutopilot: { enabled: true, counties: [king], monthlyRequests: 1000, dailyCap: 10, ...extra } });
const run = async (s, extra) => {
  _resetJobs();
  const calls = [];
  const job = startOutreachSweep({ locationId: `loc-old-${++n}`, client: {}, saved: saved(extra), store: s, deps: { runPull: pull(), importAgents: madeAll(calls) }, now });
  await settle();
  assert.equal(job.status, "done", job.error);
  return { job, calls };
};

test("a fixer agent from the August King pull who still has a current listing can get today's first text", async () => {
  // A pull into the August batch three days ago re-chose the hook from live listings.
  const pat = agent("e:pat@example.com", { lastSeen: daysAgo(3) });
  const s = sweepStore([autoKing, aug6], { [aug6.id]: [pat] });
  const { job, calls } = await run(s);
  assert.deepEqual(calls.map((c) => [c.batchId, c.agentKeys, c.county]), [[aug6.id, [pat.agentKey], "King, WA"]],
    "imported from the batch the row lives in, under King");
  assert.equal(job.oldBatches.picked, 1);
});

test("an agent whose only listing is from August and wasn't seen since isn't texted about it", async () => {
  const pat = agent("e:pat@example.com");
  const s = sweepStore([autoKing, aug6], { [aug6.id]: [pat] });
  const { job, calls } = await run(s);
  assert.equal(calls.length, 0, "the first text would name a listing that may have sold");
  assert.equal(job.oldBatches.stale, 1);
});

test("a row is current up to 30 days after a pull last wrote it, not a day more", () => {
  const inside = agent("e:in@example.com", { lastSeen: daysAgo(OLD_BATCH_FRESH_DAYS - 1) });
  const outside = agent("e:out@example.com", { lastSeen: daysAgo(OLD_BATCH_FRESH_DAYS + 1) });
  const { current, stale } = splitCurrent([inside, outside], { batchId: aug6.id, now });
  assert.deepEqual(current.map((r) => r.agentKey), ["e:in@example.com"]);
  assert.equal(stale, 1);
});

test("an agent a newer pull filed in another batch isn't texted from the old one, even when that row couldn't be picked", async () => {
  // The autopilot saw them yesterday and their row there isn't pickable (no
  // distress today): what we knew in September doesn't overrule it.
  const old = agent("e:pat@example.com", { lastSeen: daysAgo(5) });
  const s = sweepStore([autoKing, sep2], { [sep2.id]: [old] }, [{ agentKey: old.agentKey, batchId: autoKing.id, lastSeen: daysAgo(1) }]);
  const { job, calls } = await run(s);
  assert.equal(calls.length, 0);
  assert.equal(job.oldBatches.newer, 1);
});

test("a Spokane batch is never read for King", async () => {
  // On 2026-09-14 a King pull landed in the Spokane batch: the rows are fresh
  // and their listings are in King, and the batch is still Spokane's.
  const pat = agent("e:pat@example.com", { lastSeen: daysAgo(1) });
  const s = sweepStore([autoKing, spokane], { [spokane.id]: [pat] });
  const { calls } = await run(s);
  assert.equal(calls.length, 0);
  assert.deepEqual(oldBatchesFor([autoKing, spokane, aug6, pierceAug, loose], king).map((b) => b.id), [aug6.id, loose.id]);
});

test("a county that isn't on the list has its old batches left alone", async () => {
  const pat = agent("e:pat@example.com", { lastSeen: daysAgo(1), hook: { address: "1 Main St, Tacoma, WA 98404" } });
  const s = sweepStore([autoKing, pierceAug], { [pierceAug.id]: [pat] });
  const { calls } = await run(s);
  assert.equal(calls.length, 0, "Pierce isn't one of today's counties");
});

test("the autopilot's own row for an agent wins over the August one", async () => {
  const fresh = agent("e:pat@example.com", { lastSeen: daysAgo(1), hook: { address: "9 New St, Kent, WA 98032" } });
  const old = agent("e:pat@example.com", { lastSeen: daysAgo(1), doc: { phone: fresh.doc.phone } });
  const samePhone = agent("p:other-key", { lastSeen: daysAgo(1), doc: { phone: fresh.doc.phone } });
  const s = sweepStore([autoKing, sep2], { [autoKing.id]: [fresh], [sep2.id]: [old, samePhone] });
  const { calls } = await run(s);
  assert.deepEqual(calls.map((c) => [c.batchId, c.agentKeys]), [[autoKing.id, [fresh.agentKey]]], "one person, one text, about the newer listing");
});

test("the old batches only fill what the county's own batch left of the day", async () => {
  const many = Array.from({ length: 20 }, (_, i) => agent(`e:a${i}@example.com`, { lastSeen: daysAgo(1) }));
  const pat = agent("e:pat@example.com", { lastSeen: daysAgo(1) });
  const s = sweepStore([autoKing, sep2], { [autoKing.id]: many, [sep2.id]: [pat] });
  const { calls } = await run(s);
  assert.deepEqual(calls.map((c) => c.batchId), [autoKing.id], "20 is already more than 10 × 1.5");
});

test("the same market rules hold for an old row: price cap, rural, type, and an unlabelled distress count", async () => {
  const fresh = { lastSeen: daysAgo(1) };
  const rows = [
    agent("e:ok@example.com", fresh),
    agent("e:pricey@example.com", { ...fresh, hook: { price: 1700000 } }),
    agent("e:rural@example.com", { ...fresh, hook: { lotSize: 5 * 43560 } }),
    agent("e:mobile@example.com", { ...fresh, hook: { propertyType: "Manufactured" } }),
    // Pulls before the rule was written on the row: as in the autopilot's own batches, they stay out.
    agent("e:unlabelled@example.com", { ...fresh, doc: { distressRule: undefined } }),
  ];
  const s = sweepStore([autoKing, sep2], { [sep2.id]: rows });
  const { calls } = await run(s, { maxListPrice: 1500000 });
  assert.deepEqual(calls.flatMap((c) => c.agentKeys), ["e:ok@example.com"]);
});

test("a batch with no county in its name is read row by row, by the county the listing is in", () => {
  assert.deepEqual(batchMarket("King County, WA · Aug 6"), { county: "King", state: "WA" });
  assert.deepEqual(batchMarket("Autopilot · Pierce, WA"), { county: "Pierce", state: "WA", autopilot: true });
  assert.deepEqual(batchMarket("Seattle, WA · Aug 5"), { city: "Seattle", state: "WA" });
  assert.equal(batchMarket("Earlier pulls"), null);
  assert.equal(rowCounty({ doc: { hook: { address: "1 A St, Kent, WA 98032" } } }), "King");
  assert.equal(rowCounty({ doc: { hook: { address: "1 A St, Tacoma, WA 98404" } } }), "Pierce");
  assert.equal(rowCounty({ doc: { hook: { county: "Snohomish", address: "1 A St, Bothell, WA 98012" } } }), "Snohomish", "RentCast's own county first");
  assert.equal(rowCounty({ doc: { hook: { address: "1 A St, Bothell, WA 98012" } } }), null, "Bothell straddles two counties");
  assert.equal(rowCounty({ doc: { hook: { address: "1 A St, Spokane, WA 99201" } } }), null);
});

test("an unnamed batch gives King only its King rows", async () => {
  const kent = agent("e:kent@example.com", { lastSeen: daysAgo(1) });
  const tacoma = agent("e:tacoma@example.com", { lastSeen: daysAgo(1), hook: { address: "1 Main St, Tacoma, WA 98404" } });
  const s = sweepStore([autoKing, loose], { [loose.id]: [kent, tacoma] });
  const { calls } = await run(s);
  assert.deepEqual(calls.flatMap((c) => c.agentKeys), [kent.agentKey]);
});

test("the store says, for each batch an agent is in, when a pull last wrote their row", async () => {
  const loc = "loc-seen";
  const a = await store.createOutreachBatch(loc, { name: "King County, WA · Aug 6" });
  const b = await store.createOutreachBatch(loc, { name: "Autopilot · King, WA" });
  const doc = { name: "Pat Agent", phone: "2065550100", hook: {} };
  await store.upsertOutreachAgents(loc, a.id, [{ agentKey: "e:pat@example.com", doc }]);
  await store.upsertOutreachAgents(loc, b.id, [{ agentKey: "e:pat@example.com", doc }, { agentKey: "e:quinn@example.com", doc: { ...doc, phone: "2065550101" } }]);
  const seen = await store.listOutreachAgentsSeen(loc, { agentKeys: ["e:pat@example.com"] });
  assert.deepEqual(seen.map((x) => x.batchId).sort(), [a.id, b.id].sort());
  assert.ok(seen.every((x) => x.agentKey === "e:pat@example.com" && x.lastSeen));
  assert.deepEqual(await store.listOutreachAgentsSeen(loc, { agentKeys: [] }), []);
  assert.deepEqual(await store.listOutreachAgentsSeen("loc-other", { agentKeys: ["e:pat@example.com"] }), []);
});
