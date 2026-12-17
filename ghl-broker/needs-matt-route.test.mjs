// needs-matt-route.test.mjs — GET /api/dashboard/needs-matt, the list the
// Offers and Deals pages read once on load (2026-11-23 audit): who is on the
// GHL "Needs Matt" stage, with the one line saying why and, for a house
// waiting on his price, when the runner passes it. A cursor read only.
//
//   node --test needs-matt-route.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "needs-matt-route-test-"));
delete process.env.DATABASE_URL;

const { default: express } = await import("express");
const { store } = await import("./store.js");
const { default: createDashboardRouter } = await import("./routes/dashboard.js");
const { NEEDS_MATT_CURSOR } = await import("./shared/needs-matt.js");

const LOC = "loc-needs-matt-route";
let ghlCalls = 0;
const app = express();
app.use(express.json());
app.use("/api/dashboard", createDashboardRouter({ resolveLocation: () => ({ locationId: LOC, client: { call: async () => { ghlCalls++; return {}; } } }) }));
const server = app.listen(0);
const B = `http://127.0.0.1:${server.address().port}`;
await store.init();
test.after(() => server.close());

test("the Needs Matt list says why each person is on it and when an unpriced house gets passed, without asking GHL", async () => {
  await store.setJobCursor(LOC, NEEDS_MATT_CURSOR, { doc: { readAt: "2026-11-20T18:00:00Z", needs: {
    "agent-price": { kind: "price", rowKind: "price_it", offerId: "offer-1", why: "Price it on 12 Elm St: the agent has waited 30 hours for our number", at: "2026-11-19T18:00:00Z", landedAt: "2026-11-20T18:00:00Z", placed: true },
    "agent-yes": { kind: "yes", rowKind: "approve_number", offerId: "offer-2", why: "They agreed on 4 Oak Ave at 300K", at: "2026-11-20T18:00:00Z", landedAt: "2026-11-20T18:00:00Z", placed: true },
  } } });
  const r = await (await fetch(`${B}/api/dashboard/needs-matt`)).json();
  assert.equal(r.ok, true, r.error);
  const by = Object.fromEntries(r.needs.map((x) => [x.contactId, x]));
  assert.equal(by["agent-price"].why, "Price it on 12 Elm St: the agent has waited 30 hours for our number");
  assert.equal(by["agent-price"].offerId, "offer-1");
  assert.ok(Date.parse(by["agent-price"].passAt) > Date.parse("2026-11-20T18:00:00Z"), "a price card says when it gets passed");
  // A yes is never passed by the machine.
  assert.equal(by["agent-yes"].passAt, null);
  assert.equal(by["agent-yes"].offerId, "offer-2");
  assert.equal(ghlCalls, 0, "one cursor read, no GHL call");
});

// 2026-12-10 audit (UX10-F1): the header's Needs you chips were counted
// inside the Offers and Deals pages, so opened on Deals or Luxury the Offers
// chip read nothing, and 4 of 24 items had no row anywhere in the app and
// showed nowhere. The list now says where each item lands, so the shell can
// count it from any page, and names the ones with no row. Names invented.
test("each Needs Matt item says whether it has an offer row or a live deal, and the ones with neither carry a name to open", async () => {
  await store.createOffer({ id: "w-offer", locationId: LOC, contactId: "agent-row", contactName: "Dana Rowe", address: "12 Elm St, Kent, WA 98030", status: "sent", cashAmount: 300000 });
  await store.createOffer({ id: "w-deal", locationId: LOC, contactId: "agent-deal", contactName: "Lee Marsh", address: "4 Oak Ave, Kent, WA 98030", status: "accepted", cashAmount: 410000,
    deal: { stage: "under_contract", createdAt: "2026-12-01T18:00:00Z", investors: [{ contactId: "buyer-held" }] } });
  // An agent on the list whose answer never reached them: no offer at all.
  await store.upsertContactProfile(LOC, "agent-none", { party: "agent", name: "Pat Quill" });
  await store.setJobCursor(LOC, NEEDS_MATT_CURSOR, { doc: { readAt: "2026-12-10T18:00:00Z", needs: {
    "agent-row": { kind: "yes", rowKind: "approve_number", offerId: "w-offer", why: "They agreed on 12 Elm St", at: "2026-12-10T18:00:00Z", landedAt: "2026-12-10T18:00:00Z", placed: true },
    "agent-deal": { kind: "paper", rowKind: "paper", offerId: null, why: "Paperwork to sign", at: "2026-12-10T18:00:00Z", landedAt: "2026-12-10T18:00:00Z", placed: true },
    "agent-none": { kind: "paper", rowKind: "undelivered", offerId: null, why: "Your answer didn't reach them", at: "2026-12-10T18:00:00Z", landedAt: "2026-12-10T18:00:00Z", placed: true },
  } } });
  // A buyer's reply held on the live deal, and a blast the machine started (not a reply).
  await store.createReplyDraft({ locationId: LOC, contactId: "buyer-held", party: "investor", status: "draft", intent: "price_pushback", propertyAddress: "4 Oak Ave, Kent, WA 98030" });
  await store.createReplyDraft({ locationId: LOC, contactId: "buyer-blast", party: "investor", status: "draft", intent: "blast_open", outbound: { kind: "blast_open", offerId: "w-deal" } });

  const r = await (await fetch(`${B}/api/dashboard/needs-matt`)).json();
  assert.equal(r.ok, true, r.error);
  const by = Object.fromEntries(r.needs.map((x) => [x.contactId, x]));
  assert.deepEqual(by["agent-row"].where, { offers: true, deals: false });
  assert.deepEqual(by["agent-deal"].where, { offers: false, deals: true });
  assert.deepEqual(by["agent-none"].where, { offers: false, deals: false });
  assert.equal(by["agent-none"].name, "Pat Quill", "a row-less item carries a name for the drawer link");
  assert.equal(r.heldBuyers, 1, "a buyer's held reply on a live deal counts; a blast the machine started doesn't");
  assert.equal(ghlCalls, 0, "still no GHL call");
});

// 2026-12-16: the header showed nothing on Deals with both live deals past
// their inspection date. The deals are read once a pass now, kept a minute.
test("a deal past its inspection date counts on the Deals chip with no buyer reply held and nothing on the agent's list", async () => {
  const real = store.listDeals;
  let dealReads = 0;
  store.listDeals = async (...a) => { dealReads++; return real.apply(store, a); };
  try {
    for (const d of await store.listReplyDrafts(LOC, { party: "investor", status: "draft", limit: 50 })) await store.updateReplyDraft(d.id, { ...d, status: "dismissed" });
    const ymd = (d) => new Date(Date.now() + d * 86400000).toISOString().slice(0, 10);
    const item = (id, rule, done = false) => ({ id, label: id, gate: "under_contract", owner: "us", rule, done });
    const deal = (over) => ({ stage: "under_contract", createdAt: new Date().toISOString(), closingDate: ymd(30), investors: [{ contactId: "b9", name: "Oak Tran", status: "evaluating" }], ...over });
    await store.createOffer({ id: "w-lapsed", locationId: LOC, contactId: "agent-l", contactName: "Ira Voss", address: "20 Birch Pl, Kent, WA 98030", status: "accepted", cashAmount: 300000,
      deal: deal({ inspectionDate: ymd(-9), checklist: { items: [item("inspection", { from: "inspection", days: 0 })] } }) });
    await store.createOffer({ id: "w-fine", locationId: LOC, contactId: "agent-f", contactName: "Gil Moss", address: "22 Birch Pl, Kent, WA 98030", status: "accepted", cashAmount: 300000,
      deal: deal({ inspectionDate: ymd(-9), checklist: { items: [item("inspection", { from: "inspection", days: 0 }, true)] } }) });
    const r = await (await fetch(`${B}/api/dashboard/needs-matt?fresh=1`)).json();
    assert.equal(r.ok, true, r.error);
    assert.equal(r.heldBuyers, 0);
    assert.ok(r.dealsWaiting.includes("w-lapsed"));
    assert.ok(!r.dealsWaiting.includes("w-fine"), "going ahead: nothing to decide");
    assert.ok(r.dealsWaiting.includes("w-deal"), "the agent's item is on this one");
    assert.equal(dealReads, 1);
    await fetch(`${B}/api/dashboard/needs-matt`);
    assert.equal(dealReads, 1, "kept a minute");
  } finally { store.listDeals = real; }
});

// The chip and its filter count the same deals (2026-12-10 review of PR #40).
// Deals is one page for every lane since 2026-12-16, so a luxury lot's deal is
// on both. Names invented.
test("a builder's held reply on a luxury lot deal counts on the Deals chip, whose page shows it", async () => {
  await store.createOffer({ id: "w-lux", locationId: LOC, contactId: "agent-lux", contactName: "Rae Lund", address: "7 Cedar Ct, Bellevue, WA 98004", status: "accepted", cashAmount: 900000,
    asset: { type: "sfr", lane: "luxury" }, deal: { stage: "buyer_found", createdAt: "2026-12-02T18:00:00Z", investors: [{ contactId: "builder-held" }] } });
  await store.createReplyDraft({ locationId: LOC, contactId: "builder-held", party: "investor", status: "draft", intent: "question", propertyAddress: "7 Cedar Ct, Bellevue, WA 98004" });
  const r = await (await fetch(`${B}/api/dashboard/needs-matt?fresh=1`)).json();
  assert.equal(r.ok, true, r.error);
  assert.equal(r.heldBuyers, 1);
  assert.deepEqual(r.heldBuyerDeals, ["w-lux"]);
  assert.ok(r.dealsWaiting.includes("w-lux"));
  for (const d of await store.listReplyDrafts(LOC, { party: "investor", status: "draft", limit: 50 })) if (d.contactId === "builder-held") await store.updateReplyDraft(d.id, { ...d, status: "dismissed" });
});

test("a deal with a Needs Matt item and a buyer's held reply is one deal on the chip, the way its filter counts it", async () => {
  await store.createReplyDraft({ locationId: LOC, contactId: "buyer-held", party: "investor", status: "draft", intent: "price_pushback", propertyAddress: "4 Oak Ave, Kent, WA 98030" });
  const r = await (await fetch(`${B}/api/dashboard/needs-matt?fresh=1`)).json();
  assert.equal(r.ok, true, r.error);
  const by = Object.fromEntries(r.needs.map((x) => [x.contactId, x]));
  assert.deepEqual(by["agent-deal"].dealIds, ["w-deal"]);
  assert.deepEqual(by["agent-row"].dealIds, []);
  assert.deepEqual(r.heldBuyerDeals, ["w-deal"]);
});

test("an agent's reply held for you is on the list, a buyer's and a lot owner's are not, with their words and why, newest first, and each need names its house, without reading the book", async () => {
  await store.setJobCursor(LOC, NEEDS_MATT_CURSOR, { doc: { readAt: "2026-12-16T18:00:00Z", needs: {
    "agent-ask": { kind: "answer", rowKind: "draft_waiting", offerId: null, address: "77 Birch Ln, Kent, WA 98030", reason: "call", why: "Call them back about 77 Birch Ln", at: "2026-12-16T18:00:00Z", landedAt: "2026-12-16T18:00:00Z", placed: true },
    "agent-old": { kind: "answer", rowKind: "draft_waiting", offerId: null, why: "Landed before the list kept the house", at: "2026-12-16T18:00:00Z", landedAt: "2026-12-16T18:00:00Z", placed: true },
  } } });
  const held = (contactId, over) => store.createReplyDraft({ locationId: LOC, contactId, contactName: "Dana Invented", party: "agent", status: "draft", inbound: "Can you do a call?", reply: "Sure.", propertyAddress: "77 Birch Ln, Kent, WA 98030", ...over });
  await held("agent-first", { inbound: `What would   you pay? ${"x".repeat(300)}`, humanReason: "they asked for a number" });
  await new Promise((r) => setTimeout(r, 5));
  await held("agent-second", { autoSend: { decided: false, reason: "needs a person: a counter" } });
  await held("agent-machine", { inbound: "", outbound: { kind: "realm_check" } });
  await held("owner-1", { party: "owner", lane: "owner" });
  await held("agent-buyer", { party: "investor" });   // a buyer's reply is the Deals page's
  await held("agent-gone", { status: "sent" });
  const real = store.listOffers;
  const asked = [];
  store.listOffers = async (loc, o = {}) => { asked.push(o); return real.call(store, loc, o); };
  let r;
  try { r = await (await fetch(`${B}/api/dashboard/needs-matt?fresh=1`)).json(); } finally { store.listOffers = real; }
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.heldReplies.map((x) => x.contactId).filter((id) => /agent|owner/.test(id)), ["agent-second", "agent-first"]);
  const first = r.heldReplies.find((x) => x.contactId === "agent-first");
  assert.equal(first.text.length, 200);
  assert.match(first.text, /^What would you pay\?/);
  assert.equal(first.reason, "they asked for a number");
  assert.equal(first.address, "77 Birch Ln, Kent, WA 98030");
  assert.ok(first.draftId && first.at && first.name);
  const need = Object.fromEntries(r.needs.map((x) => [x.contactId, x]));
  assert.equal(need["agent-ask"].address, "77 Birch Ln, Kent, WA 98030");
  assert.equal(need["agent-ask"].reason, "call");
  assert.equal(need["agent-ask"].readAt, "2026-12-16T18:00:00Z", "when the list was read, so a row answered since can leave it");
  assert.equal(need["agent-ask"].offerId, null, "a house is never turned into an offer by its street");
  assert.deepEqual([need["agent-old"].address, need["agent-old"].reason], [null, null]);
  assert.ok(asked.every((o) => o.contactId), "one person's rows at a time, never the book");
});
