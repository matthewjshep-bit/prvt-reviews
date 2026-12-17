// needs-matt.test.mjs — the runner that keeps GHL's "Needs Matt" stage
// (needs-matt.js). The store is the JSON-file backend in a temp folder; the
// pipeline read, the card sync and GHL are stubs.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "needs-matt-test-"));
process.env.DATA_DIR = DIR;
delete process.env.DATABASE_URL;

const { store } = await import("./store.js");
const { runNeedsMatt, maybeRunNeedsMatt } = await import("./needs-matt.js");
const { NEEDS_MATT_CURSOR, NEEDS_MATT_EVENT } = await import("./shared/needs-matt.js");
await store.init();
test.after(async () => { await new Promise((r) => setTimeout(r, 120)); fs.rmSync(DIR, { recursive: true, force: true }); });

// Thursday 2026-10-22, 11:00am Pacific.
const NOW = Date.parse("2026-10-22T18:00:00Z");
const hoursAgo = (h) => new Date(NOW - h * 3600000).toISOString();
const ON = { ghlStages: { mode: "on" } };
const STAGES = [{ id: "s-nm", name: "Needs Matt" }, { id: "s-t1", name: "Tier 1 - Hot" }, { id: "s-t2", name: "Tier 2 - Warm" }, { id: "s-out", name: "Offer Out" }];
const ghlWith = (stages) => {
  const calls = [];
  return {
    calls,
    listPipelines: async () => [{ id: "acq", name: "Acquisitions", stages }],
    call: async (p, { method = "GET", body } = {}) => {
      calls.push({ method, path: p, body });
      if (/\/customFields$/.test(p)) return method === "GET" ? { customFields: [] } : { customField: { id: "cf-why", name: body.name } };
      return method === "PUT" ? { contact: {} } : { succeeded: true };
    },
  };
};
const YES = { id: "approve_number:o-ann", kind: "approve_number", contactId: "ann", offerId: "o-ann", address: "123 Main St, Kent, WA", amount: 715000 };
const PRICE = { id: "price_it:o-bo", kind: "price_it", contactId: "bo", offerId: "o-bo", address: "9 Elm St, Auburn, WA", readyAt: hoursAgo(30) };
const FRESH = { id: "price_it:o-cy", kind: "price_it", contactId: "cy", offerId: "o-cy", address: "4 Oak St, Kent, WA", readyAt: hoursAgo(2) };
const pipelineFor = (rows) => async () => ({ shownActions: rows, shownCalls: [], drafts: [] });
function syncStub() {
  const seen = [];
  return { seen, fn: async (a) => { seen.push({ contactId: a.contactId, need: a.needsMatt?.kind || null }); return { applied: { to: a.needsMatt ? "Needs Matt" : "Offer Out" } }; } };
}

test("an agent's yes and a house waiting a day for its price land in Needs Matt, with the why on the card once", async () => {
  const loc = "loc-land";
  const ghl = ghlWith(STAGES);
  const sync = syncStub();
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW, deps: { pipelineFor: pipelineFor([YES, PRICE, FRESH]), syncAgentCard: sync.fn } });
  assert.equal(r.stage, true);
  assert.deepEqual(sync.seen.sort((a, b) => a.contactId.localeCompare(b.contactId)), [{ contactId: "ann", need: "yes" }, { contactId: "bo", need: "price" }]);
  assert.equal(r.noted, 2);
  const notes = ghl.calls.filter((c) => c.method === "POST" && /\/notes$/.test(c.path));
  assert.equal(notes.length, 2);
  assert.match(notes.map((c) => c.body.body).join("\n"), /approve the number/);

  // The same list again: nothing to move, nothing written twice.
  const again = syncStub();
  const r2 = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW + 900000, deps: { pipelineFor: pipelineFor([YES, PRICE, FRESH]), syncAgentCard: again.fn } });
  assert.equal(again.seen.length, 0);
  assert.equal(r2.noted, 0);
  const claims = await store.listContactEventsSince(loc, hoursAgo(48), { types: [NEEDS_MATT_EVENT], limit: 50 });
  assert.equal(claims.length, 2);
});

test("the card leaves Needs Matt once the number is approved", async () => {
  const loc = "loc-leave";
  const ghl = ghlWith(STAGES);
  await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW, deps: { pipelineFor: pipelineFor([YES]), syncAgentCard: syncStub().fn } });
  const sync = syncStub();
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW + 900000, deps: { pipelineFor: pipelineFor([]), syncAgentCard: sync.fn } });
  assert.deepEqual(sync.seen, [{ contactId: "ann", need: null }]);
  assert.deepEqual(r.left, [{ contactId: "ann" }]);
  const cur = await store.getJobCursor(loc, NEEDS_MATT_CURSOR);
  assert.deepEqual(cur.doc.needs, {});
});

test("a card GHL refused to move is tried again on the next tick", async () => {
  const loc = "loc-retry";
  const ghl = ghlWith(STAGES);
  await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW, deps: { pipelineFor: pipelineFor([YES]), syncAgentCard: async () => ({ error: "GHL PUT -> 429" }) } });
  const sync = syncStub();
  await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW + 900000, deps: { pipelineFor: pipelineFor([YES]), syncAgentCard: sync.fn } });
  assert.deepEqual(sync.seen, [{ contactId: "ann", need: "yes" }]);
});

test("without a stage named Needs Matt the list is kept and no card moves", async () => {
  const loc = "loc-nostage";
  const ghl = ghlWith(STAGES.slice(1));
  const sync = syncStub();
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW, deps: { pipelineFor: pipelineFor([YES]), syncAgentCard: sync.fn } });
  assert.equal(r.stage, false);
  assert.equal(r.needs, 1);
  assert.equal(sync.seen.length, 0);
  assert.ok((await store.getJobCursor(loc, NEEDS_MATT_CURSOR)).doc.needs.ann);
});

test("a dry run lists who would go in and writes nothing", async () => {
  const loc = "loc-dry";
  const ghl = ghlWith(STAGES);
  const sync = syncStub();
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW, dryRun: true, deps: { pipelineFor: pipelineFor([YES]), syncAgentCard: sync.fn } });
  assert.deepEqual(r.entered, [{ contactId: "ann", kind: "yes" }]);
  assert.equal(sync.seen.length, 0);
  assert.equal(await store.getJobCursor(loc, NEEDS_MATT_CURSOR), null);
});

test("the tick runs only with the GHL stages on and in the day's hours", async () => {
  const deps = { pipelineFor: pipelineFor([]), syncAgentCard: syncStub().fn };
  const ghl = ghlWith(STAGES);
  assert.equal(await maybeRunNeedsMatt({ client: ghl, locationId: "loc-tick", saved: {}, store, deps, now: NOW }), null);
  assert.equal(await maybeRunNeedsMatt({ client: ghl, locationId: "loc-tick", saved: ON, store, deps, now: Date.parse("2026-10-22T11:00:00Z") }), null);
});

// Matt, 2026-10-22: "Land, then bot passes." Three days on the stage with no
// price, and the bot passes: the house is marked we passed (went quiet), and
// the pass note tells the agent.
test("a house still unpriced three days after it landed is passed, and the agent gets the pass note", async () => {
  const loc = "loc-pass";
  const ghl = ghlWith(STAGES);
  const old = 24 + 72 + 1;
  await store.createOffer({ id: "o-dee", locationId: loc, contactId: "dee", address: "5 Pine St, Kent, WA", status: "draft", cashAmount: 0 });
  await store.createOffer({ id: "o-eve", locationId: loc, contactId: "eve", address: "6 Fir St, Kent, WA", status: "draft", cashAmount: 0 });
  await store.createOffer({ id: "o-flo", locationId: loc, contactId: "flo", address: "7 Ash St, Kent, WA", status: "draft", cashAmount: 0 });
  const row = (who, h) => ({ id: `price_it:o-${who}`, kind: "price_it", contactId: who, offerId: `o-${who}`, address: "x", readyAt: hoursAgo(h) });
  // Priced since the read: Matt got to it first, nothing is passed.
  await store.updateOffer("o-flo", { ...(await store.getOffer("o-flo")), status: "new", cashAmount: 300000 });
  const rows = [row("dee", old), row("eve", 30), row("flo", old)];
  // First sight: a week-old row has never been on the stage, so nothing goes.
  const first = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW - 73 * 3600000,
    deps: { pipelineFor: pipelineFor([row("dee", old), row("flo", old)].map((x) => ({ ...x, readyAt: new Date(Date.parse(x.readyAt) - 73 * 3600000).toISOString() }))), syncAgentCard: syncStub().fn } });
  assert.deepEqual(first.passed, [], "not passed on the day it landed");
  assert.equal((await store.getOffer("o-dee")).status, "draft");
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW,
    deps: { pipelineFor: pipelineFor(rows), syncAgentCard: syncStub().fn } });
  const dee = await store.getOffer("o-dee");
  assert.equal(dee.status, "we_passed");
  assert.equal(dee.passReason?.code, "quiet");
  assert.equal(dee.passNote?.status, "due");
  assert.equal((await store.getOffer("o-eve")).status, "draft", "landed since: still his");
  assert.equal((await store.getOffer("o-flo")).status, "new", "priced since: not passed");
  assert.deepEqual(r.passed, [{ contactId: "dee", offerId: "o-dee" }]);

  // No stage in GHL: nothing is passed either.
  const loc2 = "loc-pass-off";
  await store.createOffer({ id: "o-gil", locationId: loc2, contactId: "gil", address: "8 Elm St, Kent, WA", status: "draft", cashAmount: 0 });
  await runNeedsMatt({ store, locationId: loc2, client: ghlWith(STAGES.slice(1)), ghl: ghlWith(STAGES.slice(1)), saved: ON, now: NOW,
    deps: { pipelineFor: pipelineFor([row("gil", old)]), syncAgentCard: syncStub().fn } });
  assert.equal((await store.getOffer("o-gil")).status, "draft");
});

// Matt, 2026-11-10: the clock passed houses the engine had already priced. A house with a grade-A
// or -B engine number stays on Needs Matt with that number on the card; only one without passes.
test("a house the engine priced at grade A or B stays on Needs Matt with its number and is never passed by the clock", async () => {
  const { houseKey } = await import("./shared/current-offer.js");
  const loc = "loc-engine-priced";
  const ghl = ghlWith(STAGES);
  const old = 24 + 72 + 1;
  await store.createOffer({ id: "o-hal", locationId: loc, contactId: "hal", address: "15 Cedar St, Kent, WA", status: "draft", cashAmount: 0,
    draft: { engine: { grade: "B", open: 238000, walkAway: 253000, gradeB: { mode: "shadow", open: 214250, wouldSend: true } } } });
  await store.createOffer({ id: "o-ida", locationId: loc, contactId: "ida", address: "16 Spruce St, Kent, WA", status: "draft", cashAmount: 0 });
  await store.upsertHousePricing(loc, houseKey("16 Spruce St, Kent, WA"), { address: "16 Spruce St, Kent, WA", v2: { grade: "A", open: 0, walkAway: 181000, at: hoursAgo(old) } });
  await store.createOffer({ id: "o-jo", locationId: loc, contactId: "jo", address: "17 Hemlock St, Kent, WA", status: "draft", cashAmount: 0 });
  const row = (who, h) => ({ id: `price_it:o-${who}`, kind: "price_it", contactId: who, offerId: `o-${who}`, address: { hal: "15 Cedar St, Kent, WA", ida: "16 Spruce St, Kent, WA", jo: "17 Hemlock St, Kent, WA" }[who], readyAt: hoursAgo(h) });
  const rows = ["hal", "ida", "jo"].map((w) => row(w, old));
  await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW - 73 * 3600000,
    deps: { pipelineFor: pipelineFor(rows.map((x) => ({ ...x, readyAt: new Date(Date.parse(x.readyAt) - 73 * 3600000).toISOString() }))), syncAgentCard: syncStub().fn } });
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW, deps: { pipelineFor: pipelineFor(rows), syncAgentCard: syncStub().fn } });
  assert.deepEqual(r.passed, [{ contactId: "jo", offerId: "o-jo" }], "only the house with no engine number");
  assert.equal((await store.getOffer("o-hal")).status, "draft");
  assert.equal((await store.getOffer("o-ida")).status, "draft", "the house's record counts too");
  assert.equal((await store.getOffer("o-jo")).status, "we_passed");
  const needs = (await store.getJobCursor(loc, NEEDS_MATT_CURSOR)).doc.needs;
  assert.deepEqual(needs.hal.engine, { grade: "B", open: 238000, walkAway: 253000 });
  assert.equal(needs.hal.why, "Price it on 15 Cedar St: the engine has 238K (grade B) on the draft; the agent has waited 4 days");
  assert.equal(needs.ida.engine.walkAway, 181000);
  assert.equal(needs.jo.engine, undefined);
});

// Grade C is a house the machine shouldn't buy as it stands (a manufactured home, a short sale):
// held off the clock it would sit on Needs Matt for good, so it passes like an unpriced one.
test("a grade-C house the engine priced still passes after three working days", async () => {
  const { houseKey } = await import("./shared/current-offer.js");
  const loc = "loc-engine-grade-c";
  const ghl = ghlWith(STAGES);
  const old = 24 + 72 + 1;
  await store.createOffer({ id: "o-lev", locationId: loc, contactId: "lev", address: "19 Birch St, Kent, WA", status: "draft", cashAmount: 0,
    draft: { engine: { grade: "C", open: 152000, walkAway: 167000 } } });
  await store.createOffer({ id: "o-mo", locationId: loc, contactId: "mo", address: "20 Willow St, Kent, WA", status: "draft", cashAmount: 0 });
  await store.upsertHousePricing(loc, houseKey("20 Willow St, Kent, WA"), { address: "20 Willow St, Kent, WA", v2: { grade: "C", open: 0, walkAway: 181000, at: hoursAgo(old) } });
  const row = (who, address) => ({ id: `price_it:o-${who}`, kind: "price_it", contactId: who, offerId: `o-${who}`, address, readyAt: hoursAgo(old) });
  const rows = [row("lev", "19 Birch St, Kent, WA"), row("mo", "20 Willow St, Kent, WA")];
  await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW - 73 * 3600000,
    deps: { pipelineFor: pipelineFor(rows.map((x) => ({ ...x, readyAt: new Date(Date.parse(x.readyAt) - 73 * 3600000).toISOString() }))), syncAgentCard: syncStub().fn } });
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW, deps: { pipelineFor: pipelineFor(rows), syncAgentCard: syncStub().fn } });
  assert.deepEqual(r.passed.map((x) => x.offerId).sort(), ["o-lev", "o-mo"], "on the draft or on the house's record, grade C passes");
  assert.equal((await store.getOffer("o-lev")).status, "we_passed");
  assert.equal((await store.getOffer("o-lev")).passReason?.code, "quiet");
  assert.equal((await store.getOffer("o-mo")).status, "we_passed");
});

test("the pass clock skips the weekend and his days off", async () => {
  const loc = "loc-weekend";
  const ghl = ghlWith(STAGES);
  await store.createOffer({ id: "o-kit", locationId: loc, contactId: "kit", address: "18 Laurel St, Kent, WA", status: "draft", cashAmount: 0 });
  const FRI = Date.parse("2026-10-16T17:00:00Z"); // Friday 10am Pacific
  const rows = [{ id: "price_it:o-kit", kind: "price_it", contactId: "kit", offerId: "o-kit", address: "18 Laurel St, Kent, WA", readyAt: new Date(FRI - 30 * 3600000).toISOString() }];
  const go = (now, saved = ON) => runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved, now, deps: { pipelineFor: pipelineFor(rows), syncAgentCard: syncStub().fn } });
  await go(FRI);
  const mon = await go(Date.parse("2026-10-19T18:00:00Z")); // Monday 11am: 73 clock hours, 25 working
  assert.deepEqual(mon.passDue, []);
  assert.equal((await store.getOffer("o-kit")).status, "draft", "the weekend didn't count");
  const off = { ...ON, conversationAi: { autoSend: { offDays: ["2026-10-20"] } } };
  const wedOff = await go(Date.parse("2026-10-21T17:30:00Z"), off); // Wednesday 10:30am, Tuesday off
  assert.deepEqual(wedOff.passDue, [], "a day off doesn't count either");
  const wed = await go(Date.parse("2026-10-21T17:30:00Z")); // Wednesday 10:30am: three working days
  assert.deepEqual(wed.passed, [{ contactId: "kit", offerId: "o-kit" }]);
});

test("a house the agent called cosmetic is passed at once and never lands; one with no house number is left to the bot", async () => {
  const loc = "loc-screen";
  const ghl = ghlWith(STAGES);
  await store.createOffer({ id: "o-hal", locationId: loc, contactId: "hal", address: "3 Cedar St, Kent, WA 98032", status: "draft", cashAmount: 0,
    autoUnderwrite: { message: "Mostly cosmetic" } });
  await store.createOffer({ id: "o-ida", locationId: loc, contactId: "ida", address: "125th Ave SE", status: "draft", cashAmount: 0,
    autoUnderwrite: { message: "no it's selling" } });
  const row = (who) => ({ id: `price_it:o-${who}`, kind: "price_it", contactId: who, offerId: `o-${who}`, address: "x", readyAt: hoursAgo(30) });
  const sync = syncStub();
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW,
    deps: { pipelineFor: pipelineFor([row("hal"), row("ida")]), syncAgentCard: sync.fn } });
  assert.equal(sync.seen.length, 0, "neither card moves into Needs Matt");
  assert.equal(r.needs, 0);
  const hal = await store.getOffer("o-hal");
  assert.equal(hal.status, "we_passed");
  assert.equal(hal.passReason?.code, "turnkey");
  assert.equal(hal.passNote?.status, "due");
  assert.equal((await store.getOffer("o-ida")).status, "draft", "the address chase is the bot's, nothing marked");
});

// Matt, 2026-11-09 (Ed K., 624 NW Hill St): we told him we couldn't make it work,
// he named a lower number the seller might take, and the card went to Needs Matt as a
// house to price. We'd already passed on it.
test("their number on a house we passed on keeps the card out of Needs Matt", async () => {
  const loc = "loc-walked";
  const ghl = ghlWith(STAGES);
  const noOffer = { ok: false, name: "offer_live", detail: "no open offer" };
  const counter = (who) => ({ id: `d-${who}`, contactId: who, party: "agent", status: "draft", intent: "counter", counterAmount: 595000,
    propertyAddress: `1 ${who} St, Bend, OR`, createdAt: hoursAgo(30), exception: { kind: "counter_band", passed: false, checks: [noOffer] } });
  await store.createOffer({ id: "o-ek", locationId: loc, contactId: "ek", address: "1 ek St, Bend, OR", status: "we_passed", cashAmount: null });
  await store.createOffer({ id: "o-fo", locationId: loc, contactId: "fo", address: "1 fo St, Bend, OR", status: "passed", cashAmount: null });
  const drafts = [counter("ek"), counter("fo")];
  const rows = drafts.map((d) => ({ id: `draft_waiting:o-${d.contactId}`, kind: "draft_waiting", draftId: d.id, contactId: d.contactId, offerId: `o-${d.contactId}` }));
  const sync = syncStub();
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now: NOW,
    deps: { pipelineFor: async () => ({ shownActions: rows, shownCalls: [], drafts }), syncAgentCard: sync.fn } });
  assert.deepEqual(sync.seen, [{ contactId: "fo", need: "price" }], "they passed and came back with a number: his to price");
  assert.equal(r.needs, 1);
  assert.equal((await store.getOffer("o-ek")).status, "we_passed", "our pass stands");
});

test("the clock never passes a house you have started pricing, and nothing is told to its agent", async () => {
  const loc = "loc-started";
  const ghl = ghlWith(STAGES);
  const old = 24 + 72 + 1;
  await store.createOffer({ id: "o-val", locationId: loc, contactId: "val", address: "41 Alder St, Kent, WA 98031", status: "draft", cashAmount: null,
    autoUnderwrite: { held: ["ready for your comps"] }, draft: { inputs: { arv: 600000 }, letterTerms: {}, comps: { selected: ["c1"] } } });
  await store.createOffer({ id: "o-wes", locationId: loc, contactId: "wes", address: "42 Alder St, Kent, WA 98031", status: "draft", cashAmount: null,
    autoUnderwrite: { held: ["ready for your comps"] }, draft: { inputs: { arv: 590000 } } });
  const row = (who, readyAt) => ({ id: `price_it:o-${who}`, kind: "price_it", contactId: who, offerId: `o-${who}`, address: `x ${who}`, readyAt });
  const run = (now, readyAt) => runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: ON, now,
    deps: { pipelineFor: pipelineFor(["val", "wes"].map((w) => row(w, readyAt))), syncAgentCard: syncStub().fn } });
  await run(NOW - 73 * 3600000, hoursAgo(old + 73));
  const r = await run(NOW, hoursAgo(old));
  assert.deepEqual(r.passed.map((x) => x.offerId), ["o-wes"], "the machine's own ARV on a draft isn't your work");
  const val = await store.getOffer("o-val");
  assert.equal(val.status, "draft");
  assert.equal(val.draft.inputs.arv, 600000);
  assert.equal(val.passNote, undefined);
  const kept = (await store.getJobCursor(loc, NEEDS_MATT_CURSOR)).doc.needs.val;
  assert.equal(kept.started, true);
  assert.equal(kept.address, "x val", "the house, for the list");
});

test("turning automatic pricing off doesn't pass every house that was waiting on a retry at once", async () => {
  const loc = "loc-retry-off";
  const ghl = ghlWith(STAGES);
  const APIFY = "stopped early — Zillow comps lookup failed (Apify 401)";
  await store.createOffer({ id: "o-xan", locationId: loc, contactId: "xan", address: "43 Alder St, Kent, WA 98031", status: "draft", cashAmount: 0, autoUnderwrite: { held: [APIFY] } });
  await store.updateOffer("o-xan", { ...(await store.getOffer("o-xan")), createdAt: new Date(NOW - 9 * 86400000).toISOString() });
  const on = { ...ON, autoPricing: { enabled: true }, conversationAi: { enabled: true, driver: { timers: { enabled: true } } }, keyHealth: { enabled: true } };
  const run = (saved, now) => runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved, now,
    deps: { pipelineFor: pipelineFor([{ id: "price_it:o-xan", kind: "price_it", contactId: "xan", offerId: "o-xan", address: "x", readyAt: hoursAgo(200) }]), syncAgentCard: syncStub().fn } });
  await run(on, NOW - 120 * 3600000);
  await run(on, NOW - 900000);
  const off = { ...on, autoPricing: { enabled: false } };
  assert.deepEqual((await run(off, NOW)).passed, [], "its days start now");
  assert.equal((await store.getOffer("o-xan")).status, "draft");
  assert.deepEqual((await run(off, NOW + 900000)).passed, [], "and the next tick doesn't start them over or pass it");
});

// A review-only draft (review-recovery.js: the dry run that never prices or
// sends) was off the pass clock on main for good: nothing retries it, and only
// a person ends it. Automatic pricing off stops new ones and changes nothing
// for the old: they wait for you, and no pass note goes to their agent.
test("a review-only draft is never passed by the clock, with automatic pricing on or off, as before", async () => {
  const ghl = ghlWith(STAGES);
  const old = 24 + 72 + 1;
  for (const [loc, saved] of [["loc-review-on", { ...ON, autoPricing: { enabled: true } }], ["loc-review-off", ON]]) {
    await store.createOffer({ id: `o-rv-${loc}`, locationId: loc, contactId: "rv", address: "36 Alder St, Kent, WA 98031", status: "draft", cashAmount: 0,
      autoUnderwrite: { reviewOnly: true, held: ["Recovered for review only. No automatic offer."] } });
    const rows = [{ id: `price_it:o-rv-${loc}`, kind: "price_it", contactId: "rv", offerId: `o-rv-${loc}`, address: "x rv", readyAt: hoursAgo(old) }];
    const run = (now, shift = 0) => runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved, now,
      deps: { pipelineFor: pipelineFor(rows.map((x) => ({ ...x, readyAt: new Date(Date.parse(x.readyAt) - shift).toISOString() }))), syncAgentCard: syncStub().fn } });
    await run(NOW - 73 * 3600000, 73 * 3600000);
    const r = await run(NOW);
    assert.equal(r.needs, 1, loc);
    assert.deepEqual(r.passDue, [], loc);
    assert.deepEqual(r.passed, [], loc);
    assert.equal((await store.getOffer(`o-rv-${loc}`)).status, "draft", loc);
  }
});

// 2026-11-23 review of the retry hold (AH-2): the pass clock held every
// stopped-early draft until its retry, but some never get one — too old for
// the timer, a rejected key nobody can name, the timers or the key check
// switched off. Those sat on Needs Matt with no pass date for good.
test("a stopped-early draft no retry will ever reach goes back on the pass clock; one a retry can still reach waits", async () => {
  const loc = "loc-retry-hold";
  const ghl = ghlWith(STAGES);
  const old = 24 + 72 + 1;
  const APIFY = "stopped early — Zillow comps lookup failed (Apify 401)";
  const make = async (who, address, held, ageDays) => {
    await store.createOffer({ id: `o-${who}`, locationId: loc, contactId: who, address, status: "draft", cashAmount: 0, autoUnderwrite: { held: [held] } });
    const o = await store.getOffer(`o-${who}`);
    await store.updateOffer(o.id, { ...o, createdAt: new Date(NOW - ageDays * 86400000).toISOString() });
  };
  await make("ru", "31 Alder St, Kent, WA", APIFY, 22);                                   // past the retry's 21 days
  await make("sy", "32 Alder St, Kent, WA", "stopped early — HTTP 401", 5);              // whose key? nobody can say
  await make("ty", "33 Alder St, Kent, WA", APIFY, 5);                                    // a retry can still come
  await make("uma", "34 Alder St, Kent, WA", "stopped early — 403 Alder St not found", 5); // a street number, not a key
  const row = (who) => ({ id: `price_it:o-${who}`, kind: "price_it", contactId: who, offerId: `o-${who}`, address: `x ${who}`, readyAt: hoursAgo(old) });
  const rows = ["ru", "sy", "ty", "uma"].map(row);
  const retryOn = { ...ON, autoPricing: { enabled: true }, conversationAi: { enabled: true, driver: { timers: { enabled: true } } }, keyHealth: { enabled: true } };
  await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: retryOn, now: NOW - 73 * 3600000,
    deps: { pipelineFor: pipelineFor(rows.map((x) => ({ ...x, readyAt: new Date(Date.parse(x.readyAt) - 73 * 3600000).toISOString() }))), syncAgentCard: syncStub().fn } });
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: retryOn, now: NOW, deps: { pipelineFor: pipelineFor(rows), syncAgentCard: syncStub().fn } });
  assert.deepEqual(r.passDue.map((x) => x.offerId).sort(), ["o-ru", "o-sy", "o-uma"]);
  assert.deepEqual(r.passed.map((x) => x.offerId).sort(), ["o-ru", "o-sy", "o-uma"]);
  assert.equal((await store.getOffer("o-ty")).status, "draft", "its retry can still come: it waits");

  // The key check switched off: no retry of a rejected key will come, so it goes on the clock.
  const loc2 = "loc-retry-hold-off";
  await store.createOffer({ id: "o-vi", locationId: loc2, contactId: "vi", address: "35 Alder St, Kent, WA", status: "draft", cashAmount: 0, autoUnderwrite: { held: [APIFY] } });
  const vi = [{ ...row("vi") }];
  const keyOff = { ...retryOn, keyHealth: { enabled: false } };
  await runNeedsMatt({ store, locationId: loc2, client: ghl, ghl, saved: keyOff, now: NOW - 73 * 3600000,
    deps: { pipelineFor: pipelineFor(vi.map((x) => ({ ...x, readyAt: new Date(Date.parse(x.readyAt) - 73 * 3600000).toISOString() }))), syncAgentCard: syncStub().fn } });
  const r2 = await runNeedsMatt({ store, locationId: loc2, client: ghl, ghl, saved: keyOff, now: NOW, deps: { pipelineFor: pipelineFor(vi), syncAgentCard: syncStub().fn } });
  assert.deepEqual(r2.passed, [{ contactId: "vi", offerId: "o-vi" }]);
});

// The 2026-12-10 audit (BOTOUT-2, BOT-5): held replies to agents reached no
// one. With conversationAi.heldToNeedsMatt on, a reply held for a person and
// a reply that sent flagged for one land as paper, with the hold's reason and
// none of their words. Off (the default), neither does. Made-up words.
test("a held reply and a reply sent flagged for a person land on Needs Matt only with the switch on", async () => {
  const held = { id: "d-hr", contactId: "hr", party: "agent", status: "draft", intent: "question", inboundKind: "text",
    inbound: "Is your buyer okay signing our buyer agency form first?", reply: "Sure thing", needsHuman: true,
    humanReason: "they asked about a buyer-rep agreement", propertyAddress: "6 Fir Ln, Kent, WA", createdAt: hoursAgo(6), flags: [] };
  const sent = { id: "d-sf", contactId: "sf", party: "agent", status: "sent", autoSent: true, intent: "status_check", inboundKind: "text",
    inbound: "Any update? Seller wants proof of funds today", reply: "Working on it", needsHuman: true,
    humanReason: "they want proof of funds today", propertyAddress: "7 Fir Ln, Kent, WA", createdAt: hoursAgo(3), sentAt: hoursAgo(3) };
  const rows = [{ id: "draft:d-hr", kind: "draft_waiting", draftId: held.id, contactId: "hr", address: held.propertyAddress }];
  const read = async () => ({ shownActions: rows, shownCalls: [], drafts: [held], recentDrafts: [sent], events: [] });

  const off = syncStub();
  const r0 = await runNeedsMatt({ store, locationId: "loc-held-off", client: ghlWith(STAGES), ghl: ghlWith(STAGES), saved: ON, now: NOW, deps: { pipelineFor: read, syncAgentCard: off.fn } });
  assert.equal(r0.needs, 0, "off by default");
  assert.equal(off.seen.length, 0);

  const loc = "loc-held-on";
  const ghl = ghlWith(STAGES);
  const sync = syncStub();
  const on = { ...ON, conversationAi: { enabled: true, heldToNeedsMatt: { enabled: true, sentFlagged: true } } };
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: on, now: NOW, deps: { pipelineFor: read, syncAgentCard: sync.fn } });
  assert.deepEqual(sync.seen.sort((a, b) => a.contactId.localeCompare(b.contactId)), [{ contactId: "hr", need: "paper" }, { contactId: "sf", need: "paper" }]);
  const cur = await store.getJobCursor(loc, NEEDS_MATT_CURSOR);
  assert.equal(cur.doc.needs.hr.why, "Their text on 6 Fir Ln is held for you: they asked about a buyer-rep agreement");
  assert.equal(cur.doc.needs.sf.why, "The bot answered their text on 7 Fir Ln and flagged it for you: they want proof of funds today");
  const notes = ghl.calls.filter((c) => c.method === "POST" && /\/notes$/.test(c.path)).map((c) => c.body.body).join("\n");
  assert.doesNotMatch(notes, /buyer agency form|Seller wants|Sure thing|Working on it/, "their words and ours stay off the card");
  assert.deepEqual(r.passDue, [], "nothing to pass: paper never passes");

  // He texted the one and called the other: both leave on the next read.
  const after = async () => ({ shownActions: rows, shownCalls: [], drafts: [held], recentDrafts: [sent],
    events: [{ type: "hand_reply", contactId: "hr", at: hoursAgo(1) }, { type: "call_summary", contactId: "sf", at: hoursAgo(1), data: { durationSec: 300 } }] });
  const left = syncStub();
  const r2 = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: on, now: NOW + 900000, deps: { pipelineFor: after, syncAgentCard: left.fn } });
  assert.equal(r2.needs, 0);
  assert.deepEqual(left.seen.map((x) => x.need), [null, null]);
});

// Review of PR #39: the card says it leaves once he emails them, but the
// Today read carries no email_sent events, so an email of his never cleared
// it. The runner reads his sent emails itself while the switch is on.
test("a held reply leaves Needs Matt once Matt emailed them", async () => {
  const held = { id: "d-em", contactId: "em", party: "agent", status: "draft", intent: "question", inboundKind: "text",
    inbound: "Can you send the terms over?", reply: "Sure", needsHuman: true,
    humanReason: "they want the terms in writing", propertyAddress: "3 Ash Ct, Kent, WA", createdAt: hoursAgo(6), flags: [] };
  const rows = [{ id: "draft:d-em", kind: "draft_waiting", draftId: held.id, contactId: "em", address: held.propertyAddress }];
  const read = async () => ({ shownActions: rows, shownCalls: [], drafts: [held], recentDrafts: [], events: [] });
  const loc = "loc-held-email";
  const ghl = ghlWith(STAGES);
  const on = { ...ON, conversationAi: { enabled: true, heldToNeedsMatt: { enabled: true } } };
  const r = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: on, now: NOW, deps: { pipelineFor: read, syncAgentCard: syncStub().fn } });
  assert.equal(r.needs, 1);

  await store.appendContactEvents(loc, "em", [{ type: "email_sent", at: hoursAgo(1), source: "gmail", dedupeKey: "gmail:test-em" }]);
  const left = syncStub();
  const r2 = await runNeedsMatt({ store, locationId: loc, client: ghl, ghl, saved: on, now: NOW + 900000, deps: { pipelineFor: read, syncAgentCard: left.fn } });
  assert.equal(r2.needs, 0);
  assert.deepEqual(left.seen, [{ contactId: "em", need: null }]);
});

// Review of PR #39: a held text from the night before landed although they
// texted again the next evening and the bot answered within a minute. The
// newer text sits in the read's recent drafts, sent.
test("a held text they wrote past, and we answered, doesn't land on Needs Matt from the runner", async () => {
  const held = { id: "d-wp", contactId: "wp", party: "agent", status: "draft", intent: "question", inboundKind: "text",
    inbound: "Will you cover a referral fee?", reply: "Let me check", needsHuman: true,
    humanReason: "fee terms are yours to answer", propertyAddress: "2 Yew Ct, Kent, WA", createdAt: hoursAgo(20), flags: [] };
  const newer = { id: "d-wp2", contactId: "wp", party: "agent", status: "sent", autoSent: true, intent: "status_check", inboundKind: "text",
    inbound: "Any word?", reply: "Still on it", propertyAddress: "2 Yew Ct, Kent, WA", createdAt: hoursAgo(3), sentAt: hoursAgo(3) };
  const rows = [{ id: "draft:d-wp", kind: "draft_waiting", draftId: held.id, contactId: "wp", address: held.propertyAddress }];
  const on = { ...ON, conversationAi: { enabled: true, heldToNeedsMatt: { enabled: true } } };
  const run = (recentDrafts, loc) => runNeedsMatt({ store, locationId: loc, client: ghlWith(STAGES), ghl: ghlWith(STAGES), saved: on, now: NOW, dryRun: true,
    deps: { pipelineFor: async () => ({ shownActions: rows, shownCalls: [], drafts: [held], recentDrafts, events: [] }), syncAgentCard: syncStub().fn } });
  assert.equal((await run([], "loc-wp-a")).needs, 1, "alone, it lands");
  assert.equal((await run([newer], "loc-wp-b")).needs, 0);
});

// Review of PR #39: nobody has counted how many sent replies carry
// needsHuman (the history route leaves it off), and with holdOnNeedsHuman
// off they all send. That half has its own switch, off with held replies on;
// the dry run counts them, switch or no switch, so Matt can see the number
// before he turns it on.
test("a reply sent flagged for a person stays off Needs Matt until its own switch is on, and the dry run counts it", async () => {
  const sent = (n) => ({ id: `d-sc${n}`, contactId: `sc${n}`, party: "agent", status: "sent", autoSent: true, intent: "status_check", inboundKind: "text",
    inbound: "Any update?", reply: "Working on it", needsHuman: true, humanReason: "they want a call today",
    propertyAddress: `${n} Elm Ct, Kent, WA`, createdAt: hoursAgo(3), sentAt: hoursAgo(3) });
  const price = { ...PRICE, contactId: "sc1" };
  const read = async () => ({ shownActions: [price], shownCalls: [], drafts: [], recentDrafts: [sent(1), sent(2), sent(3)], events: [] });
  const deps = { pipelineFor: read, syncAgentCard: syncStub().fn };

  const dry = await runNeedsMatt({ store, locationId: "loc-sc-dry", client: ghlWith(STAGES), ghl: ghlWith(STAGES), saved: ON, now: NOW, dryRun: true, deps });
  assert.deepEqual(dry.sentFlagged, { on: false, rows: 3, adds: 2 }, "counted with every switch off: sc1 is on the card for its price already");
  assert.equal(dry.needs, 1);

  const heldOnly = { ...ON, conversationAi: { enabled: true, heldToNeedsMatt: { enabled: true } } };
  const r = await runNeedsMatt({ store, locationId: "loc-sc-held", client: ghlWith(STAGES), ghl: ghlWith(STAGES), saved: heldOnly, now: NOW, deps });
  assert.equal(r.needs, 1, "held replies on, flagged sends still off");
  assert.equal(r.sentFlagged.on, false);

  const both = { ...ON, conversationAi: { enabled: true, heldToNeedsMatt: { enabled: true, sentFlagged: true } } };
  const r2 = await runNeedsMatt({ store, locationId: "loc-sc-both", client: ghlWith(STAGES), ghl: ghlWith(STAGES), saved: both, now: NOW, deps });
  assert.equal(r2.needs, 3);
  assert.deepEqual(r2.sentFlagged, { on: true, rows: 3, adds: 2 });

  // The tick (no dry run) with everything off reads nothing for it.
  const r3 = await runNeedsMatt({ store, locationId: "loc-sc-off", client: ghlWith(STAGES), ghl: ghlWith(STAGES), saved: ON, now: NOW, deps });
  assert.equal(r3.sentFlagged, null);
});

// The 2026-12-12 audit: asks held for a reason nobody was told about
// (shared/stranded-asks.js). Its own switch, off; the dry run counts it first.
test("a stranded ask is counted by the dry run while off, lands once when on, and is never passed", async () => {
  const held = { id: "d-st", contactId: "st", party: "agent", status: "draft", intent: "realm_yes", inboundKind: "text",
    inbound: "Maybe. Send something in writing and I'll show him", reply: "Will do", needsHuman: false,
    propertyAddress: "5 Gum St, Kent, WA", createdAt: hoursAgo(6), flags: ["the offer didn't go out: no open offer to send"] };
  const offer = { id: "o-cc", contactId: "cc", address: "6 Gum St, Kent, WA", status: "countered", statusAt: hoursAgo(24 * 20) };
  const call = { type: "call_attempt", contactId: "cc", at: hoursAgo(30), data: { direction: "inbound" } };
  const rows = [{ id: "draft:d-st", kind: "draft_waiting", draftId: held.id, contactId: "st", address: held.propertyAddress }];
  const deps = (sync) => ({ pipelineFor: async () => ({ shownActions: rows, shownCalls: [], drafts: [held], recentDrafts: [], offers: [offer], events: [call] }), syncAgentCard: sync.fn });
  const ai = (over) => ({ ...ON, conversationAi: { enabled: true, heldToNeedsMatt: { enabled: true, ...over } } });
  const run = (loc, saved, opts = {}, sync = syncStub()) => runNeedsMatt({ store, locationId: loc, client: ghlWith(STAGES), ghl: ghlWith(STAGES), saved, now: NOW, deps: deps(sync), ...opts });

  const dry = await run("loc-st-dry", ai({}), { dryRun: true });
  assert.equal(dry.needs, 0);
  assert.deepEqual(dry.stranded, { on: false, adds: 2, byReason: { offer_stuck: 1, counter_call: 1 } });
  assert.equal((await run("loc-st-off", ai({}))).needs, 0, "off by default");

  const sync = syncStub();
  const r = await run("loc-st-on", ai({ stranded: true }), {}, sync);
  assert.deepEqual(sync.seen.map((x) => [x.contactId, x.need]).sort(), [["cc", "paper"], ["st", "paper"]]);
  assert.deepEqual([r.passDue, r.passed], [[], []]);
  const doc = (await store.getJobCursor("loc-st-on", NEEDS_MATT_CURSOR)).doc;
  assert.doesNotMatch(JSON.stringify(doc.needs), /Send me something|show him/, "their words stay off the cursor");
  // A week and a half on, still there: nothing of ours passed the house.
  const later = await runNeedsMatt({ store, locationId: "loc-st-on", client: ghlWith(STAGES), ghl: ghlWith(STAGES), saved: ai({ stranded: true }), now: NOW + 9 * 86400000, deps: deps(syncStub()) });
  assert.deepEqual([later.needs, later.passDue, later.entered], [2, [], []]);
});
