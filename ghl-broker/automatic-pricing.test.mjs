// automatic-pricing.test.mjs — the one switch over every price the machine
// makes (shared/offer-calc.js autoPricingOn, 2026-12-16). Off, which is how it
// ships, a house an agent names is a bare row for a person to price: nothing
// is bought for it, and no number nobody checked reaches an agent by any of
// the ways one can leave.
//
// The settings are the ones production runs: the offer engine live at grades A
// and B, Bricked on and sending. The router, the underwriter, the outbox
// scheduler and the JSON store are the real ones; GHL is a recorder and every
// web request is counted. Invented people and houses.
//
//   node --test automatic-pricing.test.mjs

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test, { mock } from "node:test";
import assert from "node:assert/strict";
import express from "express";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "automatic-pricing-test-"));
delete process.env.DATABASE_URL;
process.env.AUTO_UNDERWRITE_ENABLED = "true";
process.env.CARD_SENDS_ENABLED = "true";
process.env.CARD_SERVICE_URL = "http://cardgen.test";

// A Tuesday, 11am Pacific: inside the machine's hours whatever day this runs.
const START = Date.parse("2026-10-06T18:00:00Z");
const HOUR = 3600000, DAY = 24 * HOUR;
mock.timers.enable({ apis: ["Date"], now: START });

const { store } = await import("./store.js");
const { default: createOffersRouter } = await import("./routes/offers.js");
const { startUnderwrite, noteTheirNumbers, QUEUE_CURSOR, ALREADY_LISTED, _resetJobs } = await import("./auto-underwrite.js");
const { sendReplyDraft, startProactive, startReply, numberWaits } = await import("./reply-agent.js");
const { sendDueDrafts } = await import("./conversation-scheduler.js");
const { loadAgentContext } = await import("./conversation-context.js");
const { runTodayTimers } = await import("./today-timers.js");
const { driveOpenPromises } = await import("./promise-driver.js");
const { sweepHeldUnderwrites } = await import("./held-underwrites.js");
const { startPassNote } = await import("./pass-note.js");
const { recordEvent } = await import("./contact-record.js");
const { waitsForPerson, appNumberUnchecked, WAITS_FOR_PERSON_LINE, PRICE_IT_HOLD, isDraftOnly } = await import("./shared/offer-status.js");
await store.init();

const realFetch = globalThis.fetch;
test.after(() => { globalThis.fetch = realFetch; mock.timers.reset(); server.closeAllConnections(); server.close(); fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true }); });

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const bought = [];          // every paid request: Apify, the model, Bricked, RentCast
let modelSays = "Sounds good.";
let modelReads = {};        // what the model made of their text, over the plain answer
globalThis.fetch = async (input, init = {}) => {
  const u = String(input?.url || input);
  if (u.startsWith("http://127.0.0.1:")) return realFetch(input, init);
  if (u.includes("geocoding.geo.census.gov")) return json({ result: { addressMatches: [] } });
  if (u.startsWith("http://cardgen.test")) return new Response(Buffer.from([0xff, 0xd8, 0xff, 0xd9]), { status: 200, headers: { "content-type": "image/jpeg", "x-image-width": "1080", "x-image-height": "1400" } });
  if (/anthropic|apify|bricked|rentcast|realestateapi/i.test(u)) bought.push(new URL(u).host);
  if (u.includes("anthropic")) return json({ id: "m", type: "message", role: "assistant", model: "m", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 },
    content: [{ type: "text", text: JSON.stringify({ intent: "realm_check", confidence: "high", needsHuman: false, humanReason: "", reply: modelSays, summary: "", propertyAddress: "", counterAmount: 0, ...modelReads }) }] });
  return json({ features: [], elements: [] });
};

let LOC = "";
let who = { tags: ["agent"] };
const left = [];            // everything that reached the agent
const thread = [];
const client = {
  call: async (p, o = {}) => {
    const method = o.method || "GET";
    const body = typeof o.body === "string" ? JSON.parse(o.body || "{}") : o.body || {};
    if (method === "POST" && p.startsWith("/conversations/messages")) { left.push(body); return { messageId: `m${left.length}` }; }
    if (method === "GET" && /^\/contacts\/[^/?]+$/.test(p)) return { contact: { id: p.split("/").pop(), firstName: "Dana", phone: "+12065550100", email: "dana@example.com", ...who } };
    if (p.startsWith("/conversations/search")) return { conversations: [{ id: "v1", lastMessageDate: Date.now() }] };
    if (/^\/conversations\/[^/]+\/messages/.test(p)) return { messages: { messages: thread } };
    if (p.endsWith("/customFields")) return { customFields: [] };
    return {};
  },
};
const router = createOffersRouter({ resolveLocation: () => ({ locationId: LOC, client }), uploadDir: process.env.DATA_DIR, publicBaseUrl: "http://broker.test" });
const app = express();
app.use(express.json());
app.use("/offers", router);
const server = app.listen(0);
const api = async (method, p, body) => {
  const r = await realFetch(`http://127.0.0.1:${server.address().port}/offers${p}`, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, body: await r.json() };
};

// Production, 2026-12-16: the engine live, Bricked on and sending, every
// follow-through on, and no autoPricing key at all.
const PROD = {
  aiApiKey: "sk-ant-x", apifyToken: "apify-x", brickedApiKey: "bk", autoUnderwriteMode: "engine",
  // The walk-away answers the engine's own counters by itself (pricingV2.walkaway).
  pricingV2: { liveA: true, liveB: "live", walkaway: true }, brickedOnDrafts: true, brickedSendsConfident: true,
  conversationAi: {
    enabled: true, ai: { batchMachineDrafts: false }, autoSend: { channels: ["sms"], minConfidence: "medium", quietHours: { start: "08:00", end: "21:00", timeZone: "America/Los_Angeles" } },
    driver: { timers: { enabled: true }, promises: { enabled: true } },
    parties: { agent: {
      autoSend: { enabled: true, intents: ["realm_check", "take_check"] }, takeCheck: { enabled: true }, realmCheck: { enabled: true, leadWhenConfident: true },
      followUp: { enabled: true }, passNote: { enabled: true },
      requote: { enabled: true, maxPerOffer: 1, maxArvLiftPct: 10, maxRepairCutPct: 25 },
      sendOffer: { onClearUnderwrite: true, channels: ["sms"], docs: ["image", "pdf"], afterFloat: { enabled: true, silenceHours: 24 } },
      counterBand: { enabled: true, dailyCap: 2, acceptance: true, maxAmount: 0 }, counterHold: { enabled: true, checkIns: 2, callWithinPct: 10 },
    } },
  },
};
const ON = { ...PROD, autoPricing: { enabled: true } };

let n = 0;
async function fresh(settings = PROD) {
  LOC = `loc-ap-${++n}`; who = { tags: ["agent"] };
  left.length = 0; thread.length = 0; bought.length = 0; modelReads = {};
  mock.timers.setTime(START);
  _resetJobs();
  await store.saveOfferSettings(LOC, settings);
  return LOC;
}
const until = async (fn, ms = 6000) => { const t0 = performance.now(); for (;;) { const v = await fn(); if (v || performance.now() - t0 > ms) return v; await new Promise((r) => setTimeout(r, 10)); } };
const saved = () => store.getOfferSettings(LOC);
const deps = async () => router.conversationDepsFor({ locationId: LOC, client, saved: await saved() });
const rows = () => store.listOffers(LOC, { limit: 50 });
const floats = async () => (await store.listReplyDrafts(LOC, { limit: 50 })).filter((d) => d.outbound);
const tick = () => sendDueDrafts({ store, locations: [{ locationId: LOC, client }], live: true, send: sendReplyDraft, paceMs: 0, now: Date.now() });
const said = (inbound, over = {}) => store.createReplyDraft({ locationId: LOC, contactId: "a1", party: "agent", status: "sent", channel: "sms", inbound, reply: "Thanks, let me look.",
  createdAt: new Date(START - 2 * HOUR).toISOString(), sentAt: new Date(START - 2 * HOUR).toISOString(), ...over });
const ADDRESS = "2210 Quarry Ave N, Shoreline, WA 98133";
// The engine's own number, priced and never sent: grade A, live.
const enginePriced = async (over = {}) => store.createOffer({
  id: crypto.randomUUID(), locationId: LOC, contactId: "a1", contactName: "Dana Invented", address: ADDRESS, cashAmount: 250000, arv: 500000, repairs: 70000,
  status: "new", statusHistory: [], sends: [], imageUrl: "https://example.org/a.jpg", pdfUrl: "https://example.org/a.pdf",
  calc: { settings: {}, inputs: { arv: 500000, repairs: 70000 }, offers: { cash: { amount: 250000 } } },
  pricing: { live: true, grade: "A", triage: "workable", moves: 0, arv: 500000, rehab: 70000, investorPrice: 280000, open: 250000, walkAway: 265000 },
  autoUnderwrite: { jobId: `j-${n}`, basis: "engine", passed: true, grade: "A", held: [], startedAt: new Date(START - 6 * HOUR).toISOString(), finishedAt: new Date(START - 6 * HOUR).toISOString() },
  ...over,
});
const approve = async (o) => store.updateOffer(o.id, { ...(await store.getOffer(o.id)), approved: { amount: 250000, at: new Date(START).toISOString(), by: "today" } });
const named = async (over = {}) => (await deps()).startUnderwrite({ contactId: "a1", message: "2210 Quarry Ave N needs a roof", address: ADDRESS, askingPrice: 290000, ...over });

/* ---------- a house an agent names ---------- */

test("with production's settings, a house an agent names becomes a row to price: nothing is bought and nothing leaves", async () => {
  await fresh();
  await recordEvent({ store, locationId: LOC, contactId: "a1", party: "agent", type: "agent_estimate", at: new Date(START - HOUR).toISOString(), address: ADDRESS, source: "conversation",
    data: { arv: 520000, rehab: 60000 } });
  const r = await named();
  assert.equal(r.skipped, null);
  assert.equal(r.job.manual, true);
  assert.ok(await until(() => r.job.finishedAt), "the run never finished");
  const [row, ...more] = await rows();
  assert.equal(more.length, 0);
  assert.equal(row.status, "draft");
  assert.equal(row.cashAmount, null);
  assert.ok(row.autoUnderwrite.held.includes(PRICE_IT_HOLD));
  assert.equal(isDraftOnly(row), true, "Today reads it as a house to price");
  assert.equal(row.autoUnderwrite.theirArv, 520000, "what the agent said rides beside it");
  assert.equal(row.autoUnderwrite.theirRepairs, 60000);
  assert.equal(row.autoUnderwrite.message, "2210 Quarry Ave N needs a roof");
  assert.equal(row.draft.inputs.askingPrice, 290000);
  assert.ok(!(Number(row.draft.inputs.arv) > 0), "and never in the form's own ARV");
  assert.deepEqual(bought, [], "no comps, no photo scan, no Bricked, no model");
  mock.timers.setTime(START + 26 * HOUR);
  await tick();
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.now() });
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.now() });
  assert.deepEqual(left, [], "nothing went to the agent");
  assert.deepEqual(await floats(), [], "and nothing is waiting to");
});

test("a house named with no keys saved is still a row to price", async () => {
  await fresh({ conversationAi: PROD.conversationAi });
  const { job } = await named();
  assert.ok(await until(() => job.finishedAt));
  assert.equal((await rows())[0]?.status, "draft");
});

test("the same house named again keeps its one row, and their new numbers are added to it", async () => {
  await fresh();
  const { job } = await named();
  await until(() => job.finishedAt);
  const again = await named({ message: "any word on Quarry?" });
  assert.equal(again.skipped, ALREADY_LISTED);
  assert.equal((await rows()).length, 1);
  await recordEvent({ store, locationId: LOC, contactId: "a1", party: "agent", type: "agent_estimate", at: new Date(START).toISOString(), address: ADDRESS, source: "conversation", data: { arv: 505000 } });
  await noteTheirNumbers({ store, locationId: LOC, offerId: job.offerId });
  assert.equal((await store.getOffer(job.offerId)).autoUnderwrite.theirArv, 505000);
});

test("a homeowner's house named while pricing is by hand stays on the Luxury page", async () => {
  await fresh();
  who = { tags: ["lot-owner"] };
  const { job } = await named();
  await until(() => job.finishedAt);
  assert.equal((await store.getOffer(job.offerId)).asset?.lane, "luxury");
});

test("a run a deploy killed and a house still waiting in line both come back as rows to price", async () => {
  await fresh();
  await store.createReplyDraft({ locationId: LOC, contactId: "a2", contactName: "Robin Invented", party: "agent", status: "sent", channel: "sms", inbound: "14 Fern Ct needs everything", reply: "Running it.",
    propertyAddress: "14 Fern Ct, Kent, WA 98031", createdAt: new Date(START - 2 * HOUR).toISOString(), actions: [{ type: "start_underwrite", status: "done", detail: "underwrite started" }] });
  await store.setJobCursor(LOC, QUEUE_CURSOR, { at: new Date(START).toISOString(), doc: { items: [{ contactId: "a1", address: ADDRESS, message: "needs a roof", at: new Date(START - DAY).toISOString() }] } });
  mock.timers.setTime(START + 2 * HOUR);
  const back = await router.restartVanishedUnderwrites({ client, locationId: LOC, now: Date.now() });
  const line = await router.drainUnderwriteQueue({ client, locationId: LOC, now: Date.now() });
  assert.equal(back.restarted, 1, JSON.stringify(back));
  assert.equal(line.started, 1, JSON.stringify(line));
  assert.ok(await until(async () => (await rows()).length === 2));
  for (const o of await rows()) { assert.equal(o.status, "draft"); assert.equal(o.cashAmount, null); assert.ok(o.autoUnderwrite.held.includes(PRICE_IT_HOLD)); }
  assert.deepEqual(bought, []);
  assert.deepEqual(left, []);
});

test("pressing Retry on a held house puts it back on the list, and the nightly sweep keeps it there", async () => {
  await fresh();
  const { job } = await named();
  await until(() => job.finishedAt);
  const r = await api("POST", "/automations/underwrite/retry", { contactId: "a1", address: ADDRESS, replaceOfferId: job.offerId });
  assert.equal(r.status, 202, JSON.stringify(r.body));
  await until(async () => (await api("GET", `/automations/underwrite?jobId=${r.body.jobId}`)).body.job.finishedAt);
  const all = await rows();
  assert.equal(all.length, 1);
  assert.equal(all[0].id, job.offerId, "the same row");
  assert.ok(all[0].autoUnderwrite.held.includes(PRICE_IT_HOLD));
  assert.deepEqual(bought, []);
  // The sweep may still ask what the seller would take; it passes and re-runs nothing.
  await sweepHeldUnderwrites({ client, locationId: LOC, saved: await saved(), store, sendsEnabled: true, deps: await deps(), now: START + 10 * HOUR });
  assert.equal((await store.getOffer(job.offerId))?.status, "draft");
  assert.deepEqual(left, []);
});

/* ---------- work a person has started ---------- */

const halfPriced = () => store.createOffer({ locationId: LOC, status: "draft", contactId: "a1", address: ADDRESS, cashAmount: 310000,
  autoUnderwrite: { held: ["fewer than 3 renovated comps"], startedAt: new Date(START - 3 * DAY).toISOString() },
  draft: { inputs: { address: ADDRESS, arv: 600000, rehab: 80000 }, letterTerms: {}, cashPreview: 310000, comps: { selected: [1, 2], result: { comps: [1, 2, 3] } } } });

for (const [what, settings] of [["off", PROD], ["on", { ...ON, autoUnderwriteMode: "skeleton", brickedOnDrafts: false }]]) {
  test(`an agent giving us their numbers never wipes a house you have started pricing, with automatic pricing ${what}`, async () => {
    for (const replace of [false, true]) {
      await fresh(settings);
      const d = await halfPriced();
      await store.updateOffer(d.id, { ...(await store.getOffer(d.id)), createdAt: new Date(START - 3 * DAY).toISOString(), updatedAt: new Date(START - 3 * DAY).toISOString() });
      const { job } = await startUnderwrite({ client, locationId: LOC, saved: await saved(), store, contactId: "a1", address: ADDRESS, message: "I'd say 610 done", deps: {}, ...(replace ? { replaceOfferId: d.id } : {}) });
      if (job) await until(() => job.finishedAt);
      const all = await rows();
      assert.equal(all.length, 1, "no second row either");
      const now = await store.getOffer(d.id);
      assert.equal(now?.cashAmount, 310000);
      assert.deepEqual([now.draft.inputs.arv, now.draft.inputs.rehab, now.draft.cashPreview], [600000, 80000, 310000]);
      assert.deepEqual(now.draft.comps.selected, [1, 2]);
    }
  });
}

/* ---------- every way a number can leave ---------- */

test("a run that finishes after automatic pricing went off sends neither its letter nor its float", async () => {
  await fresh();
  const o = await enginePriced();
  const d = router.underwriteDepsFor({ client, locationId: LOC, saved: ON });
  await d.onOfferCreated({ offer: await store.getOffer(o.id), job: { compsUsed: [1, 2, 3, 4], held: [] } });
  await d.onOfferCreated({ offer: await store.getOffer(o.id), job: null });
  assert.deepEqual(left, []);
  assert.deepEqual(await floats(), []);
  const now = await store.getOffer(o.id);
  assert.equal(now.autoSendPending, undefined, "and it isn't queued to try again");
});

test("a letter queued before anyone checked the number is dropped with the reason; an agent's own yes still goes", async () => {
  await fresh();
  await said("Interested, send it");
  const pending = { reason: "outside the auto-send hours", at: new Date(START - HOUR).toISOString(), by: "grade_a" };
  const o = await enginePriced({ autoSendPending: pending });
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.now() });
  assert.deepEqual(left, []);
  const now = await store.getOffer(o.id);
  assert.equal(now.autoSendPending, undefined);
  assert.equal(now.autoSendGaveUp.reason, WAITS_FOR_PERSON_LINE);

  await fresh();
  await said("That number works, send it");
  await enginePriced({ autoSendPending: { ...pending, by: "audit" } });
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.now() });
  assert.ok(left.length >= 1, "their yes is answered");
});

test("the four-hour timer doesn't float a number nobody checked, and floats it once someone has", async () => {
  await fresh();
  const o = await enginePriced();
  await store.updateOffer(o.id, { ...(await store.getOffer(o.id)), createdAt: new Date(START - 6 * HOUR).toISOString() });
  const asked = [];
  const run = async () => runTodayTimers({ client, locationId: LOC, saved: await saved(), store, now: Date.now(), deps: { floatOffer: async (a) => { asked.push(a); return { job: { id: "x" } }; }, listUnderwriteJobs: () => [] } });
  const r = await run();
  assert.deepEqual(asked, []);
  assert.equal(r.results.find((x) => x.move === "float")?.reason, WAITS_FOR_PERSON_LINE, JSON.stringify(r.results));
  await approve(o);
  await run();
  assert.deepEqual(asked, [{ offerId: o.id }], "its one try wasn't spent while it waited");
});

test("a number we promised isn't sent while nobody has checked it, as a text or on paper", async () => {
  for (const what of ["number", "paper"]) {
    await fresh();
    await enginePriced({ createdAt: new Date(START - 2 * HOUR).toISOString() });
    await recordEvent({ store, locationId: LOC, contactId: "a1", party: "agent", type: "promise_made", at: new Date(START - 5 * HOUR).toISOString(), address: ADDRESS, source: "conversation",
      dedupeKey: "promise_made:d1", data: { what, draftId: "d1", dueAt: new Date(START - HOUR).toISOString(), text: "I'll get back to you with a number." } });
    const did = [];
    const r = await driveOpenPromises({ client, locationId: LOC, saved: await saved(), store, sendsEnabled: true, now: Date.now(), deps: {
      floatOffer: async (a) => { did.push(a); return { job: { id: "x" } }; }, sendOfferDocs: async (a) => { did.push(a); return { ok: true }; }, listUnderwriteJobs: () => [],
      getContact: async () => ({ tags: [] }), searchOpportunities: async () => [] } });
    assert.deepEqual(did, [], what);
    assert.equal(r.results[0]?.reason, WAITS_FOR_PERSON_LINE, `${what}: ${JSON.stringify(r)}`);
  }
});

test("a float that was queued and never left gets no letter after it, and no letter goes by any machine door", async () => {
  await fresh();
  const o = await enginePriced({ proactive: { realmCheckAt: new Date(START - 2 * DAY).toISOString() } });
  await store.createReplyDraft({ locationId: LOC, contactId: "a1", party: "agent", status: "draft", channel: "sms", inbound: "", reply: "We can likely do around 250k.", outbound: { kind: "realm_check", offerId: o.id, address: ADDRESS } });
  await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.now() });
  const d = await deps();
  for (const door of [{ unattended: true }, { machine: true }, { unattended: true, forRecord: true }]) {
    const r = await d.sendOfferDocs({ contactId: "a1", offerId: o.id, transcript: "AGENT: let me know", ...door });
    assert.equal(r.ok, false);
    assert.equal(r.reason, WAITS_FOR_PERSON_LINE);
  }
  assert.deepEqual(left, []);
  assert.equal((await d.sendOfferDocs({ contactId: "a1", offerId: o.id, transcript: "AGENT: let me know" })).ok, true, "you pressing Send sends it");
});

test("a float or a take check already counting down is held when its number is one nobody checked; one you pressed goes", async () => {
  await fresh();
  const o = await enginePriced();
  const queue = (kind, over = {}) => store.createReplyDraft({ locationId: LOC, contactId: "a1", party: "agent", status: "scheduled", channel: "sms", inbound: "", intent: kind,
    reply: kind === "realm_check" ? "On Quarry we can likely do around 250k. In the realm?" : "I'm seeing Quarry around 500k done. What's the seller hoping to get?",
    sendAt: new Date(START - 60000).toISOString(), outbound: { kind, offerId: o.id, address: ADDRESS, ...over } });
  const held = [await queue("realm_check"), await queue("take_check")];
  await tick(); await tick();
  assert.deepEqual(left, []);
  for (const d of held) {
    const now = await store.getReplyDraft(d.id);
    assert.equal(now.status, "draft");
    // A float you pressed before the deploy has no mark that says so: the row says it waits for your Send.
    assert.equal(now.autoSend.reason, `${WAITS_FOR_PERSON_LINE}, so it waits for your Send`);
  }
  await queue("realm_check", { checked: true });
  await tick();
  assert.equal(left.length, 1);
});

test("the bot's own book lists no number nobody checked, so a reply can't quote it", async () => {
  await fresh();
  await enginePriced();
  const s = await saved();
  const read = (waits) => loadAgentContext({ store, locationId: LOC, contactId: "a1", mattPrices: true, waits });
  const now = await read((o) => waitsForPerson(o, s));
  assert.match(now.text, /NO NUMBER YET/);
  assert.doesNotMatch(now.text, /250,?000|500,?000|70,?000/);
  assert.ok(![...now.amounts].includes(250000), "nor may the model say it");
  const [o] = await rows();
  await approve(o);
  assert.match((await read((x) => waitsForPerson(x, s))).text, /250,?000/, "checked, it can be quoted");
});

test("the machine asks nothing that leans on a number nobody checked", async () => {
  await fresh();
  const o = await store.getOffer((await enginePriced()).id);
  for (const kind of ["realm_check", "take_check"]) {
    const r = await startProactive({ client, locationId: LOC, saved: await saved(), store, contactId: "a1", kind, offer: o, sendsEnabled: true, deps: await deps() });
    assert.equal(r.waitsForYou, true, kind);
  }
  const float = await (await deps()).floatOffer({ offerId: o.id });
  assert.match(float.skipped, /waiting for you to approve the number/);
  assert.equal((await store.getOffer(o.id)).proactive, undefined, "not filed as a float that was refused");
  assert.deepEqual(bought, []);
});

// The yes put its own mark on the offer (in the realm, or agreed at our
// number), and the marks read as "they have it": the letter left in the same
// breath, at a number nobody had checked or said.
test("an agent's yes to something else sent them our offer at a number nobody had checked or given them", async () => {
  const agent = PROD.conversationAi.parties.agent;
  const live = { ...PROD, conversationAi: { ...PROD.conversationAi, autoSend: { ...PROD.conversationAi.autoSend, debounceSec: 0 }, parties: { agent: { ...agent,
    autoSend: { enabled: true, intents: ["realm_yes", "acceptance"] }, counterBand: { enabled: true, acceptance: true },
    intentRules: { realm_yes: { mode: "auto", actions: [{ type: "mark_offer_realm_yes" }, { type: "send_offer", mode: "auto", channels: ["sms"], docs: ["image", "pdf"] }] } } } } } };
  const reply = async (intent, message, set = async () => {}) => {
    await fresh(live);
    const o = await enginePriced();
    await set(o);
    thread.push({ id: "i1", direction: "inbound", messageType: "TYPE_SMS", body: message, dateAdded: new Date(START - 60000).toISOString() });
    modelSays = "What does their timing look like on 2210 Quarry?"; modelReads = { intent, propertyAddress: ADDRESS };
    const { job } = await startReply({ client, locationId: LOC, saved: await saved(), store, contactId: "a1", message, sendsEnabled: true, deps: await deps() });
    await until(() => job.status !== "running");
    return { d: await store.getReplyDraft(job.draftId), o: await store.getOffer(o.id) };
  };
  for (const [intent, message] of [["realm_yes", "Yes 2210 Quarry is in the realm for the seller"], ["acceptance", "Yes that works for the seller on 2210 Quarry, send it over"]]) {
    const { d, o } = await reply(intent, message);
    assert.deepEqual(left, [], `${intent}: nothing left`);
    assert.equal(o.agreed, undefined, `${intent}: not agreed at a number they never saw`);
    assert.equal(o.realm, undefined, intent);
    assert.equal(waitsForPerson(o, live), true, intent);
    assert.equal(d.status, "draft", d.autoSend?.reason);
    assert.match(d.autoSend.reason, /waiting for you to approve the number/);
    assert.equal(d.paperHold?.offerId, o.id, "the row says which offer waits");
    // One already held for a reason of its own keeps that reason.
    const passed = await reply(intent, message, async (x) => store.updateOffer(x.id, { ...x, status: "we_passed", statusAt: new Date(START - DAY).toISOString() }));
    assert.match(passed.d.autoSend.reason, /yes after we passed/, passed.d.autoSend.reason);
    assert.deepEqual(left, [], intent);
    // The same yes to a number they have goes on as it always did.
    const had = await reply(intent, message, async () => weTexted("On 2210 Quarry we can do 250k"));
    assert.equal(had.o.agreed?.amount, 250000, intent);
    if (intent === "realm_yes") assert.ok(left.length >= 1, "the letter goes");
  }
});

// Production has the walk-away on (pricingV2.walkaway) with the counter band:
// an agent's number at or under the engine's walk-away was taken, a little over
// it was countered back at it, and "too low" stepped us up, each by itself and
// with the letter, on a number nobody had checked and the agent never had.
const counters = [
  ["their number under the walk-away", "Seller would take 260k on 2210 Quarry", { intent: "counter", counterAmount: 260000 }],
  ["their number just over ours", "Seller said she could do 255k on 2210 Quarry", { intent: "counter", counterAmount: 255000 }],
  ["too low, with no number", "That is too low for the seller on 2210 Quarry, can you come up?", { intent: "rejection", counterAmount: 0 }],
  ["their number a little over the walk-away", "Seller needs 285k on 2210 Quarry", { intent: "counter", counterAmount: 285000 }],
];
const answer = async (settings, message, reads, set = async () => {}) => {
  await fresh({ ...settings, conversationAi: { ...settings.conversationAi, autoSend: { ...settings.conversationAi.autoSend, debounceSec: 0 } } });
  // The address on the form too, so a re-issue keeps it.
  const o = await enginePriced({ proactive: { takeCheckAt: new Date(START - 2 * HOUR).toISOString() },
    calc: { settings: {}, inputs: { arv: 500000, repairs: 70000, propertyAddress: ADDRESS, address: ADDRESS }, offers: { cash: { amount: 250000 } } } });
  await set(o);
  thread.push({ id: `i${thread.length}`, direction: "inbound", messageType: "TYPE_SMS", body: message, dateAdded: new Date(START - 60000).toISOString() });
  modelSays = "Appreciate you asking the seller. Let me look at that and come back to you."; modelReads = { propertyAddress: ADDRESS, ...reads };
  const { job } = await startReply({ client, locationId: LOC, saved: await saved(), store, contactId: "a1", message, sendsEnabled: true, deps: await deps() });
  await until(() => job.status !== "running");
  mock.timers.setTime(START + 20 * 60000); await tick();
  return { d: await store.getReplyDraft(job.draftId), o: await store.getOffer(o.id) };
};
test("the walk-away took an agent's number, countered back or stepped up on a price nobody checked or gave them, and sent the letter by itself", async () => {
  for (const [label, message, reads] of counters) {
    const { d, o } = await answer(PROD, message, reads);
    assert.deepEqual(left.map((m) => m.message), [], label);
    assert.equal(o.cashAmount, 250000, label);
    assert.equal(o.agreed, undefined, label);
    assert.equal(o.counterBand, undefined, label);
    assert.equal(Number(o.pricing.moves) || 0, 0, label);
    assert.equal(waitsForPerson(o, await saved()), true, label);
    assert.equal(d.status, "draft", `${label}: ${d.autoSend?.reason}`);
    const held = await store.listReplyDrafts(LOC, { status: "draft", messageLane: "agents", answersOnly: true, limit: 20 });
    assert.ok(held.some((x) => x.id === d.id), `${label}: on Needs you`);
  }
  // A number they have, or automatic pricing on: the walk-away answers as it always did.
  for (const [settings, set] of [[PROD, async () => weTexted("On 2210 Quarry we can do 250k")], [ON, async () => {}]]) {
    const { o } = await answer(settings, counters[0][1], counters[0][2], set);
    assert.equal(o.agreed?.amount, 260000);
    assert.equal(o.agreed?.via, "walkaway");
    assert.ok(left.some((m) => /260/.test(m.message || "")), JSON.stringify(left.map((m) => m.message)));
  }
});

// The backstop under the reply agent: each of these, run by the machine,
// made the number read as theirs, and the letter could follow.
test("a machine's re-issue at their counter, an in-the-realm mark or an accepted mark made a price nobody checked or gave them the agent's", async () => {
  const marks = {
    "re-issue": (d, by) => d.reviseOfferToCounter({ contactId: "a1", addressHint: ADDRESS, amount: 260000, by: by === "you" ? "you" : "walkaway" }),
    "move": (d, by) => d.reviseOfferToCounter({ contactId: "a1", addressHint: ADDRESS, amount: 257500, by: by === "you" ? "you" : "walkaway", move: true }),
    "realm": (d, by) => d.setOfferRealm({ contactId: "a1", addressHint: ADDRESS, answer: "yes", ...(by === "you" ? { byPerson: true } : {}) }),
    "agreed": (d, by, o) => d.markOfferAgreed({ contactId: "a1", offerId: o.id, ...(by === "you" ? { byPerson: true } : {}) }),
  };
  for (const [what, mark] of Object.entries(marks)) {
    await fresh();
    const o = await enginePriced();
    const r = await mark(await deps(), "machine", o);
    assert.equal(r.ok, false, `${what}: ${JSON.stringify(r)}`);
    assert.equal(r.waitsForYou, true, what);
    const now = await store.getOffer(o.id);
    assert.equal(now.cashAmount, 250000, what);
    assert.equal(now.agreed, undefined, what);
    assert.equal(now.realm, undefined, what);
    assert.equal(now.counterBand, undefined, what);
    assert.equal(waitsForPerson(now, await saved()), true, what);
    // A person's press goes, and so does the machine's on a number they have.
    assert.equal((await mark(await deps(), "you", o)).ok, true, `${what}: a person`);
    await fresh();
    const had = await enginePriced();
    weTexted("On 2210 Quarry we can do 250k");
    assert.equal((await mark(await deps(), "machine", had)).ok, true, `${what}: a number they have`);
  }
});

// A reply waiting out its typing delay or quiet hours when the deploy lands was
// written while the number was still in the bot's book.
test("a reply queued before the deploy texted a price nobody checked or gave them as it left", async () => {
  const queued = async (reply) => store.createReplyDraft({ locationId: LOC, contactId: "a1", party: "agent", status: "scheduled", channel: "sms", inbound: "What could you do on 2210 Quarry?", intent: "question",
    reply, propertyAddress: ADDRESS, sendAt: new Date(START - 60000).toISOString(), createdAt: new Date(START - 5 * 60000).toISOString() });
  await fresh();
  await enginePriced();
  const d = await queued("We can do around 250k as-is on 2210 Quarry.");
  await tick();
  assert.deepEqual(left, []);
  const now = await store.getReplyDraft(d.id);
  assert.equal(now.status, "draft");
  assert.match(now.autoSend.reason, /waiting for you to approve the number, so it waits for your Send/);
  // One that names no number of ours goes, and so does the number once they have it, or with pricing on.
  await fresh();
  await enginePriced();
  await queued("Let me look at the comps on 2210 Quarry and come back to you.");
  await tick();
  assert.equal(left.length, 1);
  for (const [settings, set] of [[PROD, async () => weTexted("On 2210 Quarry we can do 250k")], [ON, async () => {}]]) {
    await fresh(settings);
    await enginePriced();
    await set();
    await queued("We can do around 250k as-is on 2210 Quarry.");
    await tick();
    assert.equal(left.length, 1, JSON.stringify(settings.autoPricing));
  }
});

test("a goodbye on a house nobody priced carries no number of the engine's, and doesn't hint at one", async () => {
  await fresh({ ...PROD, pricingV2: { ...PROD.pricingV2, passSaysNumber: true } });
  const at = new Date(START - 5 * 60000).toISOString();
  const o = await store.createOffer({ locationId: LOC, contactId: "a1", contactName: "Dana Invented", address: ADDRESS, cashAmount: null, status: "we_passed", statusAt: at, passReason: { code: "quiet", at, by: "needs-matt" },
    passNote: { status: "due", markedAt: at } });
  const { houseKey } = await import("./shared/current-offer.js");
  await store.upsertHousePricing(LOC, houseKey(ADDRESS), { houseKey: houseKey(ADDRESS), address: ADDRESS, reads: {}, history: [], evidence: [], outcome: null, v2: { grade: "A", open: 250000, walkAway: 265000 } });
  let wrote = null;
  await startPassNote({ client, locationId: LOC, saved: await saved(), store, contactId: "a1", sendsEnabled: true, startProactive, now: Date.now(),
    deps: { draft: async (a) => { wrote = a.outbound; return { intent: "pass_note", confidence: "high", needsHuman: false, humanReason: "", reply: "Going to pass on Quarry. Got anything else that needs work?", summary: "", propertyAddress: "", counterAmount: 0 }; } } });
  assert.ok(await until(() => wrote), "the note was written");
  const [house] = wrote.houses;
  assert.equal(house.offerId, o.id);
  assert.equal(house.number, undefined);
  assert.doesNotMatch(house.words, /number|\d{3}/);
});

/* ---------- what carries on ---------- */

test("a number you approved floats by itself as it always did", async () => {
  await fresh();
  const o = await enginePriced();
  await approve(o);
  modelSays = "Hi Dana, on 2210 Quarry Ave N we can likely do around 250k. Is that in the realm for the seller?";
  const r = await (await deps()).floatOffer({ offerId: o.id });
  assert.equal(r.skipped, null);
  assert.ok(await until(async () => (await floats()).length));
  assert.ok((await store.getOffer(o.id)).proactive.realmCheckAt);
});

test("a number the agent already has still gets its letter a day later", async () => {
  await fresh();
  const sentAt = new Date(START - 26 * HOUR).toISOString();
  const o = await enginePriced({ floatSentAt: sentAt, proactive: { realmCheckAt: sentAt } });
  await store.createReplyDraft({ locationId: LOC, contactId: "a1", party: "agent", status: "sent", channel: "sms", inbound: "", reply: "We can likely do around 250k on Quarry.", sentAt, createdAt: sentAt,
    outbound: { kind: "realm_check", offerId: o.id, address: ADDRESS } });
  thread.push({ id: "o1", direction: "outbound", messageType: "TYPE_SMS", body: "We can likely do around 250k on 2210 Quarry Ave N.", dateAdded: sentAt });
  const r = await router.sendPaperAfterSilence({ client, locationId: LOC, now: Date.now() });
  assert.equal(r.sent, 1, JSON.stringify(r));
});

// A number typed by hand or said on a call is only in the thread: the doors
// above asked the offer alone and held it back (2026-12-16).
const weTexted = (body, ago = 5 * HOUR) => thread.push({ id: `t${thread.length}`, direction: "outbound", messageType: "TYPE_SMS", body, dateAdded: new Date(START - ago).toISOString() });
const weCalled = (summary) => recordEvent({ store, locationId: LOC, contactId: "a1", party: "agent", type: "call_summary", at: new Date(START - 5 * HOUR).toISOString(), address: ADDRESS, source: "call", dedupeKey: "call:c1", data: { summary } });

test("a number the agent already had from Matt, by text or on a call, was held back from the timer and from a promise", async () => {
  for (const tell of [async () => weTexted("On 2210 Quarry we can do 250k"), async () => weCalled("We offered $250,000 and Dana is taking it to the seller.")]) {
    const t = (did) => ({ floatOffer: async (a) => { did.push(a.offerId); return { job: { id: "x" } }; }, sendOfferDocs: async (a) => { did.push(a.offerId); return { ok: true }; },
      listUnderwriteJobs: () => [], getContact: async () => ({ tags: [] }), searchOpportunities: async () => [] });
    for (const what of ["number", "paper"]) {
      await fresh();
      const o = await enginePriced({ createdAt: new Date(START - 2 * HOUR).toISOString() });
      await tell();
      await recordEvent({ store, locationId: LOC, contactId: "a1", party: "agent", type: "promise_made", at: new Date(START - 5 * HOUR).toISOString(), address: ADDRESS, source: "conversation",
        dedupeKey: "promise_made:d1", data: { what, draftId: "d1", dueAt: new Date(START - HOUR).toISOString(), text: "I'll get back to you with a number." } });
      const did = [];
      const r = await driveOpenPromises({ client, locationId: LOC, saved: await saved(), store, sendsEnabled: true, now: Date.now(), deps: t(did) });
      assert.deepEqual(did, [o.id], `${what}: ${JSON.stringify(r.results)}`);
    }
    await fresh();
    await enginePriced();
    await tell();
    const timer = await runTodayTimers({ client, locationId: LOC, saved: await saved(), store, now: Date.now(), deps: t([]) });
    assert.notEqual(timer.results.find((x) => x.move === "float")?.reason, WAITS_FOR_PERSON_LINE, JSON.stringify(timer.results));
  }
});

// The doors read 60 messages; on a busy thread the text that gave them our
// number is further back.
test("a number Matt typed into GHL 70 messages back was taken for one the agent never had, so the doors held it", async () => {
  await fresh();
  const o = await enginePriced();
  weTexted("On 2210 Quarry we can do 250k", 80 * HOUR);
  for (let i = 0; i < 70; i++) thread.push({ id: `f${i}`, direction: i % 2 ? "outbound" : "inbound", messageType: "TYPE_SMS", body: i % 2 ? "Thanks, will check." : "Any news?", dateAdded: new Date(START - (70 - i) * HOUR).toISOString() });
  assert.equal(await numberWaits({ client, store, locationId: LOC, saved: await saved(), contactId: "a1", offer: o }), "");
  thread.length = 0;
  assert.equal(await numberWaits({ client, store, locationId: LOC, saved: await saved(), contactId: "a1", offer: o }), "waits", "never given: it still waits");
});

test("a letter waiting to go was dropped although the agent had its number; a thread we can't read leaves it waiting", async () => {
  const pending = { reason: "outside the auto-send hours", at: new Date(START - HOUR).toISOString(), by: "underwrite" };
  await fresh();
  await said("Can you put that in writing?");
  const had = await enginePriced({ autoSendPending: pending });
  weTexted("On 2210 Quarry we can do 250k");
  await router.retryPendingOfferSends({ client, locationId: LOC, now: Date.now() });
  assert.notEqual((await store.getOffer(had.id)).autoSendGaveUp?.reason, WAITS_FOR_PERSON_LINE);
  assert.ok(left.length >= 1, "it goes");

  await fresh();
  await said("Can you put that in writing?");
  const o = await enginePriced({ autoSendPending: pending });
  const broken = { call: async (p, x) => { if (p.startsWith("/conversations/search")) throw new Error("GHL had a bad moment"); return client.call(p, x); } };
  await router.retryPendingOfferSends({ client: broken, locationId: LOC, now: Date.now() });
  assert.deepEqual(left, []);
  assert.deepEqual((await store.getOffer(o.id)).autoSendPending, pending);
});

test("a follow-up was held on a house where Matt had typed a lower number; the app's own number still isn't floated there", async () => {
  const agent = PROD.conversationAi.parties.agent;
  await fresh({ ...PROD, conversationAi: { ...PROD.conversationAi, parties: { agent: { ...agent, followUp: { enabled: true, ladders: { offer_nudge: { enabled: true, steps: [2] } } } } } } });
  // createOffer stamps its own createdAt, so the day each was priced is set after.
  const pricedAgo = async (ago, over) => { const row = await enginePriced(over); await store.updateOffer(row.id, { ...row, createdAt: new Date(START - ago).toISOString() }); return store.getOffer(row.id); };
  const o = await pricedAgo(6 * HOUR);
  // Another house of theirs in play, and the text names neither.
  await pricedAgo(DAY, { address: "418 Fern Hollow Rd, Kent, WA 98030", cashAmount: null, status: "draft" });
  weTexted("Best we can do is 200k on that one");
  const go = async (kind, subject) => startProactive({ client, locationId: LOC, saved: await saved(), store, contactId: "a1", kind, offer: o, subject, sendsEnabled: true, deps: await deps() });
  for (const kind of ["realm_check", "take_check"]) assert.equal((await go(kind)).waitsForYou, true, kind);
  const r = await go("offer_nudge", { step: 0, steps: [2] });
  assert.ok(r.job, JSON.stringify(r));
});

test("a text about a price drop can't carry the app's newer number to an agent who has an older one of ours", async () => {
  await fresh();
  const o = await enginePriced();
  weTexted("On 2210 Quarry we could do 225k");
  modelSays = "Saw the price move on 2210 Quarry. Would the seller look at something closer to our 250k now?";
  const r = await startProactive({ client, locationId: LOC, saved: await saved(), store, contactId: "a1", kind: "price_drop", offer: o, subject: { from: 300000, to: 280000 }, sendsEnabled: true, deps: await deps() });
  assert.ok(r.job, JSON.stringify(r));
  await until(() => r.job.status !== "running");
  const d = (await store.listReplyDrafts(LOC, { limit: 50 })).find((x) => x.outbound?.kind === "price_drop");
  assert.equal(d?.status, "draft", r.job.error || "");
  assert.match((d.flags || []).join(" "), /\$250,000, which is not in the offer book/);
  assert.deepEqual(left, []);
});

test("paper still waits when the price we texted isn't the one the app would put on it", async () => {
  await fresh();
  const o = await enginePriced();
  weTexted("We can do 225k", 10 * DAY);
  const r = await (await deps()).sendOfferDocs({ contactId: "a1", offerId: o.id, unattended: true });
  assert.equal(r.reason, WAITS_FOR_PERSON_LINE);
  assert.deepEqual(left, []);
});

test("their own numbers on our offer come back as a re-quote for you to press, and the offer is as it was", async () => {
  await fresh();
  const o = await enginePriced({ status: "sent", floatSentAt: new Date(START - DAY).toISOString(), cashAmount: 250000 });
  await recordEvent({ store, locationId: LOC, contactId: "a1", party: "agent", type: "agent_estimate", at: new Date(START + HOUR).toISOString(), address: ADDRESS, source: "conversation", data: { arv: 530000, rehab: 55000 } });
  mock.timers.setTime(START + 2 * HOUR);
  const r = await (await deps()).requoteFromAgentNumbers({ contactId: "a1", addressHint: ADDRESS });
  assert.equal(r.waitsForYou, true, JSON.stringify(r));
  assert.ok(r.to > 250000);
  const now = await store.getOffer(o.id);
  assert.equal(now.cashAmount, 250000);
  assert.equal((now.requotes || []).length, 0);
});

test("a re-quote you pressed was forgotten when its text couldn't go at once: the bot said there was no number, and nothing floated it", async () => {
  await fresh();
  const o = await enginePriced();
  await recordEvent({ store, locationId: LOC, contactId: "a1", party: "agent", type: "agent_estimate", at: new Date(START + HOUR).toISOString(), address: ADDRESS, source: "conversation", data: { arv: 530000, rehab: 55000 } });
  mock.timers.setTime(START + 2 * HOUR);
  const r = await (await deps()).requoteFromAgentNumbers({ contactId: "a1", addressHint: ADDRESS, byPerson: true });
  assert.equal(r.ok, true, JSON.stringify(r));
  const now = await store.getOffer(o.id);
  assert.equal(now.cashAmount, r.to);
  assert.equal(waitsForPerson(now, await saved()), false, "you chose this number");
  const book = await loadAgentContext({ store, locationId: LOC, contactId: "a1", mattPrices: true, waits: (x) => appNumberUnchecked(x, PROD) });
  assert.match(book.text, new RegExp(r.to.toLocaleString("en-US")));
});

/* ---------- the switch itself ---------- */

test("turning automatic pricing on prices only houses that come in after, whatever the page sends as the date", async () => {
  await fresh({ ...PROD, autoUnderwriteMode: "skeleton", brickedOnDrafts: false });
  const { job } = await named();
  await until(() => job.finishedAt);
  mock.timers.setTime(START + HOUR);
  const on = await api("PATCH", "/settings", { autoPricing: { enabled: true, since: "2020-01-01T00:00:00Z" } });
  assert.equal(on.status, 200, JSON.stringify(on.body));
  assert.deepEqual((await saved()).autoPricing, { enabled: true, since: new Date(START + HOUR).toISOString() });
  bought.length = 0;
  const { job: again, skipped } = await named({ replaceOfferId: job.offerId });
  assert.ok(skipped === ALREADY_LISTED || again.manual, "the older row still waits for you");
  const queued = await startUnderwrite({ client, locationId: LOC, saved: await saved(), store, contactId: "a7", address: "14 Fern Ct, Kent, WA 98031", message: "", namedAt: new Date(START).toISOString(), deps: {} });
  assert.equal(queued.job.manual, true, "so does one that was waiting in line");
  const fresher = await startUnderwrite({ client, locationId: LOC, saved: await saved(), store, contactId: "a8", address: "15 Fern Ct, Kent, WA 98031", message: "", deps: {} });
  assert.equal(fresher.job.manual, false, "a new one is the machine's");
  await until(() => fresher.job.finishedAt);

  mock.timers.setTime(START + 2 * HOUR);
  await api("PATCH", "/settings", { autoPricing: { enabled: false } });
  assert.equal((await saved()).autoPricing.enabled, false);
});

test("a page opened before the switch moved can't put it, the mode or Bricked back when it saves", async () => {
  await fresh();
  const loaded = (await api("GET", "/settings")).body.settings;
  await api("PATCH", "/settings", { autoPricing: { enabled: true } });
  const since = (await saved()).autoPricing.since;
  await store.saveOfferSettings(LOC, { ...(await saved()), autoUnderwriteMode: "skeleton", brickedOnDrafts: false, pricingV2: { liveA: false } });

  // The whole form, from the stale page, with one unrelated field changed.
  await api("PUT", "/settings", { settings: { ...loaded, maoPctOfArv: 71 }, loaded });
  let s = await saved();
  assert.equal(s.maoPctOfArv, 71);
  assert.deepEqual(s.autoPricing, { enabled: true, since });
  assert.equal(s.autoUnderwriteMode, "skeleton");
  assert.equal(s.brickedOnDrafts, false);
  assert.equal(s.pricingV2.liveA, false);

  // A save that names only its own field.
  await api("PUT", "/settings", { settings: { maoPctOfArv: 72 } });
  s = await saved();
  assert.deepEqual(s.autoPricing, { enabled: true, since });
  assert.equal(s.autoUnderwriteMode, "skeleton");
  assert.equal(s.pricingV2.liveA, false);
  assert.equal(s.brickedSendsConfident, true);
});

/* ---------- stopping the bot, and what's held ---------- */

test("switching the Conversation AI off holds every text counting down, not the first two hundred", async () => {
  await fresh();
  for (let i = 0; i < 450; i++) await store.createReplyDraft({ locationId: LOC, contactId: `c${i}`, party: "agent", status: "scheduled", channel: "sms", inbound: "", reply: "Hi", sendAt: new Date(START + DAY).toISOString(), outbound: { kind: "agent_pulse" } });
  const r = await api("POST", "/automations/conversation/enabled", { enabled: false });
  assert.equal(r.body.held, 450);
  assert.equal(await store.countReplyDrafts(LOC, { status: "scheduled" }), 0);
});

test("the outbox preview always says how many replies wait for you and whether owner texts are paused", async () => {
  await fresh({ ...PROD, lotFinder: { focus: "builders" } });
  await said("What would you pay?", { status: "draft" });
  const plain = (await api("GET", "/automations/conversation?preview=1")).body;
  assert.equal(plain.replies, 1);
  assert.equal(plain.ownersPaused, true);
  assert.equal(plain.held, null, "the groups still come only when asked for");
  await store.saveOfferSettings(LOC, PROD);
  assert.equal((await api("GET", "/automations/conversation?preview=1")).body.ownersPaused, false);
});

test("with automatic pricing off, a house an agent names still goes for visual comps, and a person's own run doesn't", async () => {
  await fresh();
  const asked = [];
  const before = globalThis.fetch;
  globalThis.fetch = async (input, init) => (String(input?.url || input).includes("geocoding.geo.census.gov")
    ? json({ result: { addressMatches: [{ matchedAddress: "14416 369TH AVE SE, SULTAN, WA, 98294", coordinates: { x: -121.7, y: 47.86 }, addressComponents: { zip: "98294", city: "SULTAN", state: "WA", streetName: "369TH", suffixType: "AVE" } }] } })
    : before(input, init));
  try {
    const go = async (contactId, origin) => {
      const { job } = await startUnderwrite({ client, locationId: LOC, saved: PROD, store, contactId, message: "", address: "14416 369th Ave SE, Sultan, WA 98294", origin,
        deps: { visualFromAgent: (a) => { asked.push(a); } } });
      await until(() => job.finishedAt);
      return job;
    };
    const job = await go("agent-1", "workflow");
    assert.equal(job.manual, true);
    assert.ok(job.offerId, "the Price it row is made as before");
    assert.equal(asked.length, 1);
    assert.deepEqual([asked[0].lat, asked[0].lng, asked[0].contactId], [47.86, -121.7, "agent-1"]);
    await go("agent-2", "operator");
    assert.equal(asked.length, 1);
    assert.deepEqual(bought, []);
  } finally { globalThis.fetch = before; }
});

test("a house the bot passed on, or is still asking about, was read as added to your list and never on it", async () => {
  for (const stage of ["ask", "pass"]) {
    await fresh();
    await said("It just needs paint", { qualify: { stage, address: ADDRESS, why: "test" } });
    const { job } = await named();
    await until(() => job.finishedAt);
    const [row] = await rows();
    assert.equal(row?.status, "draft", stage);
    assert.equal(row.autoUnderwrite.logOnly, true);
    assert.equal(left.length, 0);
    // Nobody hears about it, now or when it goes stale, and the bot's book doesn't have it.
    for (const wait of [DAY, 40 * DAY]) {
      mock.timers.setTime(START + wait);
      await sweepHeldUnderwrites({ client, locationId: LOC, saved: await saved(), store, sendsEnabled: true, deps: await deps(), pace: 0 });
      await driveOpenPromises({ client, locationId: LOC, saved: await saved(), store, sendsEnabled: true, deps: await deps() });
      assert.equal((await floats()).length, 0, `${stage} after ${wait / DAY} days`);
    }
    const now = await store.getOffer(row.id);
    assert.ok(!now.passNote, "no we're-out note is owed on it");
    assert.equal(left.length, 0);
    assert.deepEqual(bought, []);
  }
});

test("a logged house stays out of the bot's book until the conversation takes it up, and is one row throughout", async () => {
  await fresh();
  const log = async (over = {}) => { const r = await (await deps()).startUnderwrite({ contactId: "a1", message: "2210 Quarry Ave N", address: ADDRESS, logOnly: true, ...over }); if (r.job) await until(() => r.job.finishedAt); return r; };
  await log();
  const book = async () => JSON.stringify(await loadAgentContext({ store, locationId: LOC, contactId: "a1" }));
  assert.doesNotMatch(await book(), /2210 Quarry/);
  assert.equal((await log()).skipped, ALREADY_LISTED);
  assert.equal((await named()).skipped, ALREADY_LISTED);
  const [row, ...more] = await rows();
  assert.deepEqual(more, []);
  assert.equal(row.autoUnderwrite.logOnly, undefined, "an ordinary row to price now");
  assert.match(await book(), /2210 Quarry/);
});

test("a run with no address yet swallowed the house the agent named next", async () => {
  await fresh();
  const d = await deps();
  const [a, b] = await Promise.all([d.startUnderwrite({ contactId: "a1", message: "got one", address: "" }), d.startUnderwrite({ contactId: "a1", message: ADDRESS, address: ADDRESS })]);
  assert.ok(b.job && b.job.id !== a.job?.id && !b.deduped);
  await until(() => a.job.finishedAt && b.job.finishedAt);
  assert.ok((await rows()).some((o) => /2210 Quarry/.test(o.address)));
});

test("two houses in one text, or one named before another, were both pulled onto the newest and one was lost", async () => {
  await fresh();
  const NEWER = "88 Alder St, Kent, WA 98031";
  const both = `${ADDRESS} needs a roof and ${NEWER} is a teardown`;
  thread.push({ messageType: "TYPE_SMS", direction: "inbound", dateAdded: new Date(START - HOUR).toISOString(), body: both },
    { messageType: "TYPE_SMS", direction: "inbound", dateAdded: new Date(START - HOUR / 2).toISOString(), body: `Anything on ${NEWER}?` });
  await store.appendContactEvents(LOC, "a1", [{ type: "subject_property_set", party: "agent", at: new Date(START - HOUR).toISOString(), address: NEWER, source: "conversation" }]);
  const d = await deps();
  const run = async (o) => { const r = await d.startUnderwrite({ contactId: "a1", ...o }); if (r.job) await until(() => r.job.finishedAt); };
  await run({ message: both, address: NEWER });
  await run({ message: both, address: ADDRESS });
  await run({ message: "", address: "410 Birch Ave, Kent, WA 98031", logOnly: true });
  assert.deepEqual((await rows()).map((o) => o.address.split(",")[0]).sort(), ["2210 Quarry Ave N", "410 Birch Ave", "88 Alder St"]);
});
