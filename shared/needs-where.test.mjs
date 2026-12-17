// needs-where.test.mjs — where a Needs Matt item lands, read off one agent's
// own rows by the rules the Offers and Deals pages use (2026-12-10 audit,
// UX10-F1). Names invented.
//
//   node --test shared/needs-where.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { needWhere, needDealIds, heldBuyerCount, heldBuyerDrafts, attachNeeds, dealNextStep, dealSteps, dealsWaiting } from "./needs-where.js";

const need = (o = {}) => ({ contactId: "a1", kind: "paper", offerId: null, ...o });

test("an agent's item lands on Offers, on Deals, both or neither, the way the pages mark it", () => {
  const sent = { id: "o1", contactId: "a1", address: "12 Elm St, Kent, WA", status: "sent" };
  const live = { id: "o2", contactId: "a1", address: "4 Oak Ave, Kent, WA", status: "accepted", deal: { stage: "under_contract" } };
  const closed = { id: "o3", contactId: "a1", address: "9 Pine Rd, Kent, WA", status: "accepted", deal: { stage: "closed" } };
  assert.deepEqual(needWhere(need(), [sent]), { offers: true, deals: false });
  assert.deepEqual(needWhere(need(), [live]), { offers: false, deals: true });
  assert.deepEqual(needWhere(need(), [sent, live]), { offers: true, deals: true });
  assert.deepEqual(needWhere(need(), [closed]), { offers: false, deals: false });
  assert.deepEqual(needWhere(need(), []), { offers: false, deals: false });
});

test("a draft takes only a price item, and a luxury lot is the Luxury lane's, not Offers'", () => {
  const draft = { id: "d1", contactId: "a1", address: "1 Birch Ln, Kent, WA", status: "draft" };
  assert.deepEqual(needWhere(need({ kind: "paper" }), [draft]), { offers: false, deals: false });
  assert.deepEqual(needWhere(need({ kind: "price", offerId: "d1" }), [draft]), { offers: true, deals: false });
  const lot = { id: "l1", contactId: "a1", address: "7 Cedar Ct, Bellevue, WA", status: "sent", asset: { type: "sfr", lane: "luxury" } };
  assert.deepEqual(needWhere(need(), [lot]), { offers: false, deals: false });
});

test("someone else's rows never place an agent's item", () => {
  const theirs = { id: "o9", contactId: "a2", address: "12 Elm St, Kent, WA", status: "sent" };
  assert.deepEqual(needWhere(need(), [theirs]), { offers: false, deals: false });
});

test("held buyer replies count each buyer once, and only on a live deal", () => {
  const deals = [
    { id: "d1", address: "12 Alder Ln, Kent, WA", deal: { stage: "under_contract", investors: [{ contactId: "b1" }, { contactId: "b2" }] } },
    { id: "d2", address: "9 Pine Rd, Kent, WA", deal: { stage: "buyer_found", investors: [{ contactId: "b1" }] } },
    { id: "d3", address: "4 Oak Ave, Kent, WA", deal: { stage: "fell_through", investors: [{ contactId: "b3" }] } },
  ];
  const drafts = [
    { id: "x1", party: "investor", status: "draft", contactId: "b1" },
    { id: "x2", party: "investor", status: "draft", contactId: "b3" },
    { id: "x3", party: "investor", status: "draft", contactId: "b2", outbound: { kind: "blast_open" } },
  ];
  assert.equal(heldBuyerCount(deals, drafts), 1);
  assert.equal(heldBuyerCount(deals, []), 0);
});

// 2026-12-10 review of PR #40. Names invented.
test("a closed or fallen-through deal's row isn't marked as needing you, so the Offers filter and the count agree it's nowhere", () => {
  const closed = { id: "o3", contactId: "a1", address: "9 Pine Rd, Kent, WA", status: "accepted", deal: { stage: "closed" } };
  const fell = { id: "o4", contactId: "a1", address: "3 Fir St, Kent, WA", status: "accepted", deal: { stage: "fell_through" } };
  const sent = { id: "o1", contactId: "a1", address: "12 Elm St, Kent, WA", status: "sent" };
  const marked = attachNeeds([closed, fell, sent], [{ contactId: "a1", kind: "paper" }]);
  assert.deepEqual(marked.filter((o) => o.needsMatt).map((o) => o.id), ["o1"]);
});

test("the Deals chip counts deals: which live deals an item lands on, and which hold a buyer's reply, luxury ones included", () => {
  const live = { id: "o2", contactId: "a1", address: "4 Oak Ave, Kent, WA", status: "accepted", deal: { stage: "under_contract", investors: [{ contactId: "b1" }] } };
  const live2 = { id: "o5", contactId: "a1", address: "8 Ash Ct, Kent, WA", status: "accepted", deal: { stage: "buyer_found", investors: [] } };
  assert.deepEqual(needDealIds(need(), [live, live2]).sort(), ["o2", "o5"]);
  assert.deepEqual(needDealIds(need({ offerId: "o2" }), [live, live2]), ["o2"]);
  // Deals is one page for every lane (2026-12-16), so a luxury deal counts on it.
  const lot = { id: "l1", contactId: "a9", address: "7 Cedar Ct, Bellevue, WA", status: "accepted", asset: { type: "sfr", lane: "luxury" },
    deal: { stage: "buyer_found", investors: [{ contactId: "b2" }] } };
  assert.deepEqual(needDealIds(need({ contactId: "a9" }), [lot]), ["l1"]);
  assert.deepEqual(needWhere(need({ contactId: "a9" }), [lot]), { offers: false, deals: true });
  const drafts = [{ id: "x1", party: "investor", status: "draft", contactId: "b1" }, { id: "x2", party: "investor", status: "draft", contactId: "b2" }];
  assert.deepEqual([...heldBuyerDrafts([live, lot], drafts).keys()], ["o2", "l1"]);
});

/* ---------- the one next step (2026-12-16) ---------- */

// Both live deals were past their inspection date, one by 27 days, and the
// header showed nothing on Deals. Names invented.
const NOW = Date.parse("2026-12-16T20:00:00Z");
const ago = (n) => new Date(NOW - n * 86400000).toISOString();
const done = (...ids) => ({ items: ["inspection", "assignment_signed", "open_escrow"].map((id) => ({ id, label: id === "open_escrow" ? "Assignee's deposit to title" : id,
  gate: id === "assignment_signed" ? "buyer_found" : "under_contract", owner: "us",
  rule: id === "inspection" ? { from: "inspection", days: 0 } : { from: "contract", days: 1 }, done: ids.includes(id) })) });
const row = (deal = {}, over = {}) => ({ id: "o1", contactId: "a1", address: "12 Alder Ln, Kent, WA", status: "accepted",
  deal: { stage: "under_contract", createdAt: ago(10), closingDate: "2027-01-08", investors: [], checklist: done("inspection", "open_escrow"), ...deal }, ...over });
const buyer = (status = "evaluating", over = {}) => ({ contactId: "b1", name: "Oak Tran", status, addedAt: ago(1), ...over });
const step = (o, ctx = {}) => dealNextStep(o, { now: NOW, ...ctx });

test("a deal past its inspection date says so and counts as waiting on you, until someone says they're going ahead", () => {
  const lapsed = row({ inspectionDate: "2026-12-09", checklist: done("open_escrow"), outreachStopped: { at: ago(5) }, investors: [buyer()] });
  const s = step(lapsed);
  assert.equal(s.text, "Inspection ended Dec 9: extend it or call it off");
  assert.equal(s.tone, "late");
  assert.deepEqual(dealsWaiting([lapsed], { now: NOW }), ["o1"]);
  const goingAhead = row({ ...lapsed.deal, checklist: done("open_escrow", "inspection") });
  assert.notEqual(step(goingAhead).key, "inspection");
  assert.deepEqual(dealsWaiting([goingAhead], { now: NOW }), []);
  assert.equal(step(row({ inspectionDate: "2026-12-18", checklist: done("open_escrow") })).text, "Inspection ends Dec 18: decide");
});

test("somebody waiting on an answer comes before any date", () => {
  const o = row({ inspectionDate: "2026-12-09", checklist: done(), investors: [buyer()] });
  const held = [{ id: "x1", contactId: "b1", contactName: "Oak Tran" }];
  const n = need({ why: "They asked when we close" });
  assert.deepEqual([step(o, { held, need: n }).text, step(o, { held }).tab], ["Answer Oak Tran", "buyers"]);
  assert.equal(step(o, { need: n }).text, "Answer the agent: They asked when we close");
  assert.equal(step(o, { held: [...held, { id: "x2", contactId: "b2" }] }).text, "Answer 2 buyers");
});

test("a closing date that passed or was never set asks for one, but not on a short sale", () => {
  assert.equal(step(row({ closingDate: "2026-12-10" })).text, "Closing date passed Dec 10: closed, or a new date?");
  assert.equal(step(row({ closingDate: "" })).text, "Set the closing date");
  assert.notEqual(step(row({ closingDate: "", datesFrom: { inspection: "psa_short_sale" } })).key, "closing_missing");
});

test("with nobody on it the step is to find buyers, except while texts are stopped or were just sent", () => {
  assert.equal(step(row()).text, "Find buyers");
  assert.equal(step(row({ investors: [buyer("passed")] })).text, "Find more buyers");
  assert.equal(step(row({ outreachStopped: { at: ago(1) } })).text, "Texts stopped by you");
  assert.equal(step(row({ blasts: [{ at: ago(1) }] })).tone, "wait");
  assert.equal(step(row({ blasts: [{ at: ago(6) }] })).text, "Find more buyers");
  // None of these light the header.
  assert.deepEqual(dealsWaiting([row(), row({ investors: [buyer("passed")] }), row({ blasts: [{ at: ago(6) }] })], { now: NOW }), []);
});

test("then the assignment, the sale price, the closing list, and waiting", () => {
  assert.equal(step(row({ stage: "buyer_found", investors: [buyer("committed")] })).text, "Get the assignment signed");
  assert.equal(step(row({ stage: "assigned", investors: [buyer("committed")], checklist: done("inspection", "open_escrow", "assignment_signed") })).text, "Add what the buyer paid");
  assert.match(step(row({ investors: [buyer()], checklist: done("inspection") })).text, /^Buyer's deposit to title · \d+d overdue$/);
  assert.equal(step(row({ investors: [buyer()] })).text, "Waiting on buyers");
  assert.equal(step(row({ investors: [buyer("soft_commit")] })).text, "Waiting on Oak Tran: says yes, not signed");
  assert.equal(step(row({ stage: "closed" })), null);
  assert.equal(step(row({ stage: "fell_through", inspectionDate: "2026-12-09", checklist: done() })), null);
});

test("the page and the header place an agent's item on the same deal", () => {
  const a = row({ investors: [buyer()] });
  const b = { ...row({ investors: [buyer()] }), id: "o2", address: "9 Pine Rd, Kent, WA" };
  // The broker said which deal; the other one of the same agent's isn't marked.
  const placed = dealSteps([a, b], { needs: [need({ offerId: "o-elsewhere", dealIds: ["o2"] })], now: NOW });
  assert.equal(placed.get("o1").need, null);
  assert.equal(placed.get("o2").key, "agent");
  assert.equal(dealSteps([a], { needs: [need({ dealIds: [] })], now: NOW }).get("o1").need, null);
  // One that says nothing is matched by the agent.
  assert.equal(dealSteps([a], { needs: [need()], now: NOW }).get("o1").key, "agent");
});
