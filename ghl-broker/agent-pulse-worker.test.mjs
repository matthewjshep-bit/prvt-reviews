// agent-pulse-worker.test.mjs — the check-in plan in a process of its own
// (agent-pulse.js planAgentPulseIsolated, agent-pulse-worker.mjs).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "agent-pulse-worker-test-"));

const { store } = await import("./store.js");
const { recordEvent } = await import("./contact-record.js");
const { planAgentPulse, planAgentPulseIsolated, planAgentPulseFor, WORKER_PATH } = await import("./agent-pulse.js");
const { encodePlan, decodePlan } = await import("./agent-pulse-wire.js");
const { normalizeConversationAi } = await import("./shared/conversation-ai.js");
await store.init();

const DAY = 86400000;
const persisted = () => new Promise((r) => setTimeout(r, 250));
const savedWith = (pulse = {}) => ({
  aiApiKey: "k",
  conversationAi: normalizeConversationAi({ enabled: true }),
  outreachAutopilot: { pulse: { enabled: true, dailyCap: 0, ...pulse } },
});
const repliedAgent = async (loc, id, daysAgo = 40) => {
  await store.upsertContactProfile(loc, id, { party: "agent", name: "Agent" });
  await recordEvent({ store, locationId: loc, contactId: id, party: "agent", type: "text_summary", at: new Date(Date.now() - daysAgo * DAY).toISOString(),
    source: "conversation", dedupeKey: `ts:${id}`, data: { inbound: "nothing right now, maybe next month" } });
};

test("a plan with no daily cap keeps every seat on its way through the pipe", () => {
  const wire = JSON.parse(JSON.stringify(encodePlan({ picks: [], seats: Infinity, counts: { due: 3 } })));
  assert.equal(wire.seats, "all", "JSON has no Infinity: it goes over as a word");
  assert.equal(decodePlan(wire).seats, Infinity);
  assert.equal(decodePlan(JSON.parse(JSON.stringify(encodePlan({ picks: [], seats: 4 })))).seats, 4);
  assert.throws(() => decodePlan({ seats: 2 }), /without its picks/);
  assert.throws(() => decodePlan(null), /came back empty/);
});

test("the plan runs in a process of its own, so when it crashes, runs out of room or stalls the broker carries on", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pulse-worker-"));
  const worker = (name, body) => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
  const echo = worker("echo.mjs", 'let s="";for await (const c of process.stdin) s+=c;const inp=JSON.parse(s);process.stdout.write(JSON.stringify({picks:[{contactId:"c1"}],seats:"all",counts:{},got:{loc:inp.locationId,cards:inp.tierCards}}));');
  const crash = worker("crash.mjs", 'process.stderr.write("the events table went away\\n");process.exit(3);');
  const hog = worker("hog.mjs", 'const keep=[];for(;;)keep.push(new Array(1e6).fill(Math.random()));');
  const hang = worker("hang.mjs", "setInterval(()=>{},1000);");
  const garbage = worker("garbage.mjs", 'process.stdout.write("not json");');
  try {
    const plan = await planAgentPulseIsolated({ locationId: "loc-w", tierCards: new Map([["c1", { tier: "t2", movedAt: null }]]), workerPath: echo });
    assert.deepEqual(plan.picks, [{ contactId: "c1" }]);
    assert.equal(plan.seats, Infinity, "no cap comes back as no cap");
    assert.deepEqual(plan.got, { loc: "loc-w", cards: [["c1", { tier: "t2", movedAt: null }]] }, "the tier cards go over as pairs");
    await assert.rejects(planAgentPulseIsolated({ locationId: "loc-w", workerPath: crash }), /the check-in plan stopped \(exit 3\): the events table went away/);
    await assert.rejects(planAgentPulseIsolated({ locationId: "loc-w", workerPath: hog, heapMb: 32 }), /the check-in plan stopped/);
    await assert.rejects(planAgentPulseIsolated({ locationId: "loc-w", workerPath: hang, timeoutMs: 300 }), /took too long/);
    await assert.rejects(planAgentPulseIsolated({ locationId: "loc-w", workerPath: garbage }), /unreadable/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("the real worker plans the same check-ins the broker would, reading the same store", async () => {
  const loc = "loc-worker-real";
  await repliedAgent(loc, "ag-due", 40);
  await repliedAgent(loc, "ag-fresh", 2);
  await persisted();
  const now = Date.now();
  const saved = savedWith();
  const here = await planAgentPulse({ locationId: loc, saved, store, now });
  const apart = await planAgentPulseIsolated({ locationId: loc, saved, now, workerPath: WORKER_PATH });
  assert.ok(here.picks.some((p) => p.contactId === "ag-due"), "the agent 40 days quiet is due");
  assert.deepEqual(apart.picks.map((p) => p.contactId), here.picks.map((p) => p.contactId));
  assert.deepEqual(apart.counts, here.counts);
  assert.equal(apart.seats, Infinity, "dailyCap 0 is no cap, in the worker too");
  assert.equal(apart.settings.enabled, true);
  assert.deepEqual(apart.unjoined, here.unjoined);
});

test("the real worker refuses a plan with no location, and says so without a crash dump", async () => {
  await assert.rejects(planAgentPulseIsolated({ locationId: "", workerPath: WORKER_PATH }), /the check-in plan stopped \(exit 1\): no location/);
});

test("on the JSON store the plan stays in this process; the worker is for the production database", async () => {
  // Tests, and a laptop without DATABASE_URL, plan in-process: the worker
  // would read the same file, but the file is written on a delay.
  const loc = "loc-worker-here";
  await repliedAgent(loc, "ag-1", 40);
  const plan = await planAgentPulseFor({ locationId: loc, saved: savedWith(), store, now: Date.now() });
  assert.ok(plan.picks.some((p) => p.contactId === "ag-1"));
});
