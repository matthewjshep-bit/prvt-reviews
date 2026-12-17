// heavy-reads.test.mjs — opening Reports can't knock over the broker.
//
// 2026-11-09, 18:21 PT: the one broker that takes GHL's webhooks flapped 502
// for about six minutes right after /line. /line and /followup cached only
// after they finished, so two opens at once both ran both check-in planners;
// /outreach/pulse ran the agent planner uncached (28 seconds); Flow read the
// 3.5MB investor book on every thirty-second poll; the Autopilot tabs built
// all of Today for their switch pills; and each tick read Today three or four
// times over. On the JSON store, through the real routers.
//
// 2026-12-05: the same book, again. Buyers (Luxury's landing and the
// Dispositions page) read every investor, two 20,000-event reads, every
// unsubscribe and a 50,000-event purchase read on every open, and answered
// about 4MB; Today read the whole book every tick for a name map.
//
//   node --test heavy-reads.test.mjs

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import test from "node:test";
import assert from "node:assert/strict";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "heavy-reads-test-"));
delete process.env.DATABASE_URL;

const { default: express } = await import("express");
const { store } = await import("./store.js");
const { default: createDashboardRouter } = await import("./routes/dashboard.js");
const { default: createOutreachRouter } = await import("./routes/outreach.js");
const { default: createDispoRouter } = await import("./routes/dispo.js");
const { learnFacts } = await import("./contact-record.js");
const { _resetPulsePlans } = await import("./pulse-plans.js");
const { createMemo, createGate, settingsSig } = await import("./read-memo.js");

const LOC = "loc-heavy-reads";
const client = { call: async () => ({}) };
const resolveLocation = () => ({ locationId: LOC, client });
const dashboard = createDashboardRouter({ resolveLocation });
const app = express();
app.use(express.json());
app.use("/api/dashboard", dashboard);
app.use("/api/outreach", createOutreachRouter({ resolveLocation }));
app.use("/api/dispo", createDispoRouter({ resolveLocation }));
const server = app.listen(0);
const B = `http://127.0.0.1:${server.address().port}`;
await store.init();
test.after(() => server.close());

const DAY = 86400000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const get = async (p) => { const r = await fetch(`${B}${p}`); const j = await r.json(); assert.equal(r.status, 200, j.error); return j; };
const post = async (p, body, method = "POST") => {
  const r = await fetch(`${B}${p}`, { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  const j = await r.json(); assert.equal(r.status, 200, j.error); return j;
};

// Count calls to store methods while `fn` runs. `slowMs` makes each counted
// read take that long, the way a real database does, so requests overlap.
async function counting(names, fn, { slowMs = 0 } = {}) {
  const real = {};
  const n = Object.fromEntries(names.map((k) => [k, 0]));
  for (const k of names) {
    real[k] = store[k];
    store[k] = async (...a) => { n[k]++; if (slowMs) await new Promise((r) => setTimeout(r, slowMs)); return real[k].apply(store, a); };
  }
  try { await fn(); } finally { for (const k of names) store[k] = real[k]; }
  return n;
}

await store.saveOfferSettings(LOC, { conversationAi: { enabled: true } });
await store.createOffer({ id: crypto.randomUUID(), locationId: LOC, contactId: "agent-1", contactName: "Morgan Invented", address: "40 Bramble Rd, Kent, WA 98031",
  status: "sent", cashAmount: 280000, sends: [{ ts: ago(3), channels: ["sms"] }], statusHistory: [], createdAt: ago(5) });

test("two people opening Line at once compute it once", async () => {
  const n = await counting(["listDeals"], async () => {
    const [a, b, c] = await Promise.all([get("/api/dashboard/line"), get("/api/dashboard/line"), get("/api/dashboard/line?fresh=1")]);
    assert.equal(a.generatedAt, b.generatedAt);
    assert.equal(a.generatedAt, c.generatedAt, "?fresh=1 joins the compute already running");
  }, { slowMs: 150 });
  assert.equal(n.listDeals, 1, "one compute for three opens");
  const again = await counting(["listDeals"], () => get("/api/dashboard/line"));
  assert.equal(again.listDeals, 0, "kept a minute");
  const fresh = await counting(["listDeals"], () => get("/api/dashboard/line?fresh=1"));
  assert.equal(fresh.listDeals, 1, "?fresh=1 with nothing running computes it again");
});

test("Line, Follow-up and the outreach check-in page share one check-in plan", async () => {
  _resetPulsePlans();
  const n = await counting(["listFreshAgentListings"], async () => {
    await get("/api/dashboard/line?fresh=1");
    await get("/api/dashboard/followup?period=week&fresh=1");
    const pulse = await get("/api/outreach/pulse");
    assert.ok(pulse.counts, "the check-in page still answers");
  });
  assert.equal(n.listFreshAgentListings, 1, "the agent planner ran once for all three");

  // A settings save starts a new plan, whichever route saved.
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, lineTargets: { offersPerDay: 9 } });
  const after = await counting(["listFreshAgentListings"], () => get("/api/outreach/pulse"));
  assert.equal(after.listFreshAgentListings, 1);
});

test("the Autopilot tabs load without reading the whole pipeline", async () => {
  const n = await counting(["listOffers", "listInvestors", "listContactEventsSince"], async () => {
    const r = await get("/api/dashboard/autopilot");
    assert.ok(Array.isArray(r.autopilot.switches), "the switch pills");
    assert.equal(typeof r.autopilot.mode, "string");
    assert.equal(r.conversationEnabled, true);
    for (const key of ["scheduled", "replies", "dailyMax"]) assert.equal(typeof r[key], "number", key);
    assert.equal(typeof r.sendsEnabled, "boolean");
    const jobs = await get("/api/dashboard/jobs");
    assert.ok(jobs.jobs.length > 10 && jobs.jobs.every((j) => j.label), "the background jobs, by name");
    assert.ok(Array.isArray(jobs.errors));
  });
  assert.deepEqual(n, { listOffers: 0, listInvestors: 0, listContactEventsSince: 0 });
});

test("Flow reads its few missing names by id, never the whole investor book", async () => {
  await store.upsertInvestors(LOC, [{ contactId: "buyer-9", name: "Avery Buyer", doc: { name: "Avery Buyer" } }]);
  await store.appendContactEvents(LOC, "buyer-9", [{ type: "investor_committed", at: ago(1), source: "operator", offerId: "o-x", address: "40 Bramble Rd, Kent, WA 98031" }]);
  const n = await counting(["listInvestors", "contactNamesByIds"], async () => {
    const r = await get("/api/dashboard/flow?days=7");
    assert.equal(typeof r.coldNoReply, "number");
    assert.ok(Array.isArray(r.stages));
    const row = r.feed.find((f) => f.contactId === "buyer-9");
    if (row) assert.equal(row.contactName, "Avery Buyer");
  });
  assert.equal(n.listInvestors, 0);
  const again = await counting(["listOffers"], () => get("/api/dashboard/flow?days=7"));
  assert.equal(again.listOffers, 0, "a poll inside the window shares the last compute");
});

test("the tick's jobs share one Today read", async () => {
  const one = await counting(["listOffers"], () => dashboard.pipelineFor({ locationId: LOC, client }));
  assert.ok(one.listOffers >= 1);
  const n = await counting(["listOffers"], async () => {
    await Promise.all([dashboard.pipelineForTick({ locationId: LOC, client }), dashboard.pipelineForTick({ locationId: LOC, client })]);
    await dashboard.pipelineForTick({ locationId: LOC, client });
  });
  assert.equal(n.listOffers, one.listOffers, "ghl-calls, needs-matt and slack read Today once a tick");
  const fresh = await counting(["listOffers"], () => get("/api/dashboard/pipeline"));
  assert.equal(fresh.listOffers, one.listOffers, "GET /pipeline stays fresh on every poll");
});

test("Today names the buyers on a deal by their ids, and never reads the whole buyer book", async () => {
  await store.upsertInvestors(LOC, [{ contactId: "buyer-31", name: "Quinn Invented", doc: { name: "Quinn Invented", tags: ["investor"] } }]);
  const offer = await store.createOffer({ id: crypto.randomUUID(), locationId: LOC, contactId: "agent-31", contactName: "Lee Invented", address: "7 Fernhollow Ct, Kent, WA 98031",
    status: "accepted", cashAmount: 300000, statusHistory: [], createdAt: ago(10),
    deal: { stage: "under_contract", investors: [{ contactId: "buyer-31", status: "evaluating", addedAt: ago(1) }], stageHistory: [], createdAt: ago(2) } });
  const n = await counting(["listInvestors", "contactNamesByIds"], async () => {
    const read = await dashboard.pipelineFor({ locationId: LOC, client });
    const card = read.cards.find((c) => c.offerId === offer.id);
    assert.ok(card?.deal, "the deal is on the board");
    assert.deepEqual(card.deal.investors.map((i) => [i.contactId, i.name]), [["buyer-31", "Quinn Invented"]], "the buyer still has their name");
  });
  assert.equal(n.listInvestors, 0, "the names it needs, by id");
  assert.ok(n.contactNamesByIds >= 1);
});

test("opening Buyers twice reads the book once", async () => {
  await store.upsertInvestors(LOC, [{ contactId: "buyer-21", name: "Robin Invented", doc: { name: "Robin Invented", tags: ["investor", "dispo-city-kent"] } }]);
  let first;
  const n = await counting(["listInvestors"], async () => {
    const [a, b] = await Promise.all([get("/api/dispo/investors"), get("/api/dispo/investors")]);
    assert.deepEqual(a, b, "two opens at once share one compute");
    assert.ok(a.investors.some((i) => i.contactId === "buyer-21"));
    first = a;
    assert.deepEqual(await get("/api/dispo/investors"), a, "kept a minute");
  }, { slowMs: 100 });
  assert.equal(n.listInvestors, 1, "one read of the book for three opens");
  // The same page as before: every key the table and the counts read.
  assert.deepEqual(Object.keys(first).sort(), ["counts", "investors", "nightlySync", "ok", "syncedAt", "tags"]);
  const archivedOnly = await counting(["listInvestors"], () => get("/api/dispo/investors?status=archived"));
  assert.equal(archivedOnly.listInvestors, 1, "another filter is its own page");
});

test("a buyer tagged on Dispositions shows on the next open", async () => {
  const before = await get("/api/dispo/investors");
  assert.ok(!before.investors.some((i) => i.contactId === "agent-22"));
  const real = client.call;
  client.call = async (p, opts) => {
    if (p === "/contacts/agent-22" && !opts?.method) return { contact: { id: "agent-22", firstName: "Sage", lastName: "Invented", tags: ["agent"] } };
    if (p === "/contacts/agent-22/tags") return { tags: opts?.body?.tags || [] };
    return {};
  };
  try { await post("/api/dispo/investors/agent-22/add-to-buyers", { areas: "Kent" }); }
  finally { client.call = real; }
  const tagged = await get("/api/dispo/investors");
  assert.ok(tagged.investors.some((i) => i.contactId === "agent-22"), "the buyer Matt just tagged is on the page");
  assert.ok(tagged.counts.total > before.counts.total, "and in the counts");

  await post("/api/dispo/investors/agent-22/status", { status: "archived" });
  const archived = await get("/api/dispo/investors");
  assert.equal(archived.investors.find((i) => i.contactId === "agent-22").status, "archived", "archiving shows on the next open");

  // A buy-box fact from the buyer's own row (it saves through the contact record).
  await learnFacts({ store, locationId: LOC, contactId: "agent-22", party: "investor", facts: [{ key: "buybox_areas", value: "Auburn", source: "operator" }] });
  const told = await get("/api/dispo/investors");
  assert.match(JSON.stringify(told.investors.find((i) => i.contactId === "agent-22").buybox), /Auburn/, "a fact Matt adds shows on the next open");
});

test("a contact GHL has no record of isn't asked about again on every Today read, and the ask is one quick try", async () => {
  // Last night's audit names a contact nobody has a name for, and GHL says
  // there's no such contact (a deleted one).
  await store.setJobCursor(LOC, "conversationAudit", { doc: { last: { findings: [{ contactId: "gone-contact-1", kind: "invented_kind" }] } } });
  const asked = [];
  const real = client.call;
  client.call = async (p, opts) => {
    if (String(p).startsWith("/contacts/gone-contact-1")) {
      asked.push(opts || null);
      throw Object.assign(new Error("GHL GET /contacts/gone-contact-1 -> 404"), { status: 404 });
    }
    return {};
  };
  try {
    await get("/api/dashboard/pipeline");
    await get("/api/dashboard/pipeline");
  } finally { client.call = real; await store.setJobCursor(LOC, "conversationAudit", { doc: {} }); }
  assert.equal(asked.length, 1, "GHL's no-such-contact is kept a day, like a contact with no name");
  assert.equal(asked[0]?.retry, false, "a name is never worth the client's retries");
});

/* ---------- the pieces ---------- */

test("the heavy computes run one at a time, and one inside another doesn't wait on itself", async () => {
  const gate = createGate(1);
  let running = 0, most = 0;
  const work = () => gate(async () => { running++; most = Math.max(most, running); await new Promise((r) => setTimeout(r, 5)); running--; return "done"; });
  assert.deepEqual(await Promise.all([work(), work(), work()]), ["done", "done", "done"]);
  assert.equal(most, 1);
  assert.equal(await gate(() => gate(async () => "nested")), "nested", "no deadlock");
});

test("a memo joins a compute in flight, keeps a result, forgets a failure, and a settings change starts over", async () => {
  const memo = createMemo({ ttlMs: 1000, gate: createGate(1) });
  let runs = 0;
  const run = async () => { runs++; await new Promise((r) => setTimeout(r, 5)); return runs; };
  const [a, b] = await Promise.all([memo.get("k", run, { sig: "s1", now: 0 }), memo.get("k", run, { sig: "s1", now: 0, fresh: true })]);
  assert.deepEqual([a, b, runs], [1, 1, 1]);
  assert.equal(await memo.get("k", run, { sig: "s1", now: 500 }), 1, "kept");
  assert.equal(await memo.get("k", run, { sig: "s1", now: 1500 }), 2, "past its time, computed again");
  assert.equal(await memo.get("k", run, { sig: "s2", now: 1500 }), 3, "settings changed");
  await assert.rejects(memo.get("bad", async () => { throw new Error("no"); }, { now: 0 }));
  assert.equal(await memo.get("bad", async () => "ok", { now: 0 }), "ok", "a failure isn't kept");
  await memo.get("other", async () => "x", { now: 5000 });
  assert.equal(memo.peek("bad"), null, "a page past its time isn't held once another is made");
  assert.notEqual(settingsSig({ a: 1 }), settingsSig({ a: 2 }));
  assert.equal(settingsSig(null), settingsSig({}));
});

// 2026-12-10 review of PR #40: GET /needs-matt is the shell's light poll,
// every three minutes a tab. While a buyer's reply was held (it can be held
// for days) each poll read the whole deal book and each listed agent's rows.
// Kept a minute a location now, like Line. Names invented.
test("polling the Needs Matt list while a buyer's reply is held doesn't read the deal book every time", async () => {
  const draft = await store.createReplyDraft({ locationId: LOC, contactId: "buyer-heavy", party: "investor", status: "draft", intent: "question" });
  try {
    const n = await counting(["listDeals"], async () => {
      for (let i = 0; i < 3; i++) await get("/api/dashboard/needs-matt");
    });
    assert.equal(n.listDeals, 1, "the deal book read once for three polls");
  } finally {
    await store.updateReplyDraft(draft.id, { ...draft, status: "dismissed" });
  }
});

test("the Automation page shows a kind of text that stopped itself, and counts what waits for you", async () => {
  const saved = await store.getOfferSettings(LOC);
  await store.saveOfferSettings(LOC, { ...saved, conversationAi: { enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { outreach_nudge: { enabled: true } } } } } } });
  const before = await get("/api/dashboard/autopilot");
  await store.setJobCursor(LOC, "laneBreaker", { doc: { trips: { outreach_nudge: { at: ago(1), why: "4 of the last 50 got a STOP", rule: "stops" } } } });
  const draft = { locationId: LOC, party: "agent", intent: "question", channel: "sms", body: "ok" };
  await store.createReplyDraft({ ...draft, id: "wait-1", contactId: "agent-w1", status: "draft" });
  await store.createReplyDraft({ ...draft, id: "clock-1", contactId: "agent-w2", status: "scheduled", sendAt: ago(-1) });
  const after = await get("/api/dashboard/autopilot");
  const row = (r) => r.autopilot.switches.find((s) => s.key === "ladder:outreach_nudge");
  assert.equal(row(before).state, "drafting");
  assert.equal(row(after).state, "stopped");
  assert.match(row(after).note, /got a STOP/);
  assert.equal(after.replies, before.replies + 1);
  assert.equal(after.scheduled, before.scheduled + 1);
  await store.saveOfferSettings(LOC, saved);
});

// 2026-12-16 review: Automation said "19 replies waiting for you" and linked
// to Offers, which lists agents only (18). The 19th was a lot owner's reply,
// on Luxury; a buyer's is on its deal. Each is counted where it lives.
test("Automation counts the replies Offers lists, and says how many wait on Deals and Luxury", async () => {
  const before = await get("/api/dashboard/autopilot");
  const draft = { locationId: LOC, intent: "question", channel: "sms", body: "ok", status: "draft" };
  const made = [
    await store.createReplyDraft({ ...draft, id: "lane-agent", contactId: "agent-l1", party: "agent" }),
    await store.createReplyDraft({ ...draft, id: "lane-buyer", contactId: "buyer-l1", party: "investor" }),
    await store.createReplyDraft({ ...draft, id: "lane-owner", contactId: "owner-l1", party: "agent", partySource: "lot_owner" }),
    await store.createReplyDraft({ ...draft, id: "lane-machine", contactId: "agent-l2", party: "agent", outbound: { kind: "offer_nudge" } }),
  ];
  try {
    const after = await get("/api/dashboard/autopilot");
    assert.equal(after.replies, before.replies + 1, "only the agent's reply is on Offers");
    assert.deepEqual(after.repliesElsewhere, { deals: (before.repliesElsewhere?.deals ?? 0) + 1, luxury: (before.repliesElsewhere?.luxury ?? 0) + 1 });
  } finally {
    for (const d of made) await store.updateReplyDraft(d.id, { ...d, status: "dismissed" });
  }
});
