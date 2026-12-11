// needs-where.test.mjs — where a Needs Matt item lands, read off one agent's
// own rows by the rules the Offers and Deals pages use (2026-12-10 audit,
// UX10-F1). Names invented.
//
//   node --test shared/needs-where.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { needWhere, needDealIds, heldBuyerCount, heldOnAgentDeals, attachNeeds } from "./needs-where.js";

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

test("the Deals chip counts deals: which live deals an item lands on, and which hold a buyer's reply, luxury lots left to their lane", () => {
  const live = { id: "o2", contactId: "a1", address: "4 Oak Ave, Kent, WA", status: "accepted", deal: { stage: "under_contract", investors: [{ contactId: "b1" }] } };
  const live2 = { id: "o5", contactId: "a1", address: "8 Ash Ct, Kent, WA", status: "accepted", deal: { stage: "buyer_found", investors: [] } };
  assert.deepEqual(needDealIds(need(), [live, live2]).sort(), ["o2", "o5"]);
  assert.deepEqual(needDealIds(need({ offerId: "o2" }), [live, live2]), ["o2"]);
  const lot = { id: "l1", contactId: "a9", address: "7 Cedar Ct, Bellevue, WA", status: "accepted", asset: { type: "sfr", lane: "luxury" },
    deal: { stage: "buyer_found", investors: [{ contactId: "b2" }] } };
  const drafts = [{ id: "x1", party: "investor", status: "draft", contactId: "b1" }, { id: "x2", party: "investor", status: "draft", contactId: "b2" }];
  assert.deepEqual(heldOnAgentDeals([live, lot], drafts), { buyers: 1, dealIds: ["o2"] });
});
