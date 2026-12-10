import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DealModal, BuyerFeedback, outcomeDraft, outcomeLine, datesNote, noSalePrice } from "../DealsView.jsx";
import PsaModal from "../PsaModal.jsx";

// 2026-11-09: a deal keeps its deadlines and records who bought it.
const deal = (over = {}) => ({
  stage: "assigned", createdAt: "2026-10-01T18:00:00.000Z", contractPrice: 300000, assignmentFee: 30000,
  stageHistory: [], investors: [
    { contactId: "b-oak", name: "Oak Tran", status: "committed", agreedPrice: { amount: 312000 } },
    { contactId: "b-elm", name: "Elm Ruiz", status: "passed" },
  ], feedback: [], ...over,
});
const offer = (d) => ({ id: "o1", address: "88 Juniper Way, Kent, WA 98030", contactId: "a1", contactName: "Orla Penn", deal: d });
const render = (o) => renderToStaticMarkup(<DealModal offer={o} settings={{}} onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />);

test("closing a deal records who bought it and at what price: the form starts from the committed buyer's agreed price", () => {
  const d = outcomeDraft(deal());
  expect(d.buyerContactId).toBe("b-oak");
  expect(d.buyerName).toBe("Oak Tran");
  expect(d.price).toBe("312000");
  expect(d.fee).toBe("");
  // Nobody agreed a price: it stays blank, never contract plus the setting's fee.
  expect(outcomeDraft(deal({ investors: [{ contactId: "b-oak", name: "Oak Tran", status: "committed" }] })).price).toBe("");
});

test("a recorded sale reads as one line on the deal", () => {
  const d = deal({ stage: "closed", outcome: { buyerContactId: "b-oak", buyerName: "Oak Tran", price: 312000, fee: 12000, closedAt: "2026-11-05" } });
  expect(outcomeLine(d)).toBe("Sold to Oak Tran for $312,000 · our fee $12,000 · closed Nov 5");
  expect(render(offer(d))).toContain("Sold to Oak Tran for $312,000");
  expect(outcomeLine(deal())).toBe("");
});

test("the deal says where its dates came from, so a guess is checked against the paper", () => {
  expect(datesNote(deal({ datesFrom: { inspection: "psa", closing: "terms", earnest: "letter" }, earnestMoney: 1000, earnestDue: "feasibility" })))
    .toBe("Inspection end from the PSA we wrote. Closing from our standard terms. Earnest $1,000, due after the inspection. Check them against the signed paper.");
  expect(datesNote(deal({ datesFrom: { inspection: "psa_short_sale", closing: "", earnest: "" } })))
    .toBe("Inspection end not set: a short sale's starts at the lienholder's approval. Check them against the signed paper.");
  expect(datesNote(deal())).toBe("");
});

test("a wrong pass code can be put right from the buyers tab", () => {
  const d = deal({ stage: "under_contract", feedback: [{ contactId: "b-elm", name: "Elm Ruiz", code: "area", note: "too far out" }] });
  const html = renderToStaticMarkup(<BuyerFeedback deal={d} onFix={() => {}} />);
  expect(html).toContain("What buyers said (1)");
  expect(html).toContain("Fix a reason");
  expect(renderToStaticMarkup(<BuyerFeedback deal={d} />)).not.toContain("Fix a reason");
});

test("a PSA built after a write-up-terms letter starts at $1,000 due after feasibility", () => {
  const settings = { psa: { feasibilityDays: 10, closingDays: 21 }, conversationAi: { writeUp: { earnestMoney: 1000, earnestDue: "after inspection", inspectionDays: 14 } } };
  const html = renderToStaticMarkup(<PsaModal offer={{ id: "o1", address: "88 Juniper Way", cashAmount: 300000, terms: { earnestMoney: 1000, inspectionDays: 14 } }} settings={settings} onClose={() => {}} />);
  expect(html).toContain('value="1000"');
  expect(html).toMatch(/<option value="feasibility" selected="">3 business days after feasibility ends<\/option>/);
  expect(html).toContain('value="14"');
});

// 2026-12-05 audit (F7): every closed deal had an assignment with its total
// and no buyer row had an agreed price, so the form started blank and the
// sales went unrecorded. It starts from the assignment now, for a person to
// check and save; nothing saves by itself.
test("the outcome form starts from the assignment's total when no buyer agreed a price, with our fee as that total less the contract", () => {
  const signed = { assignment: { fields: { totalPrice: 318000 } } };
  const noAgreed = deal({ investors: [{ contactId: "b-oak", name: "Oak Tran", status: "committed" }] });
  const f = outcomeDraft(noAgreed, signed);
  expect(f.buyerContactId).toBe("b-oak");
  expect(f.price).toBe("318000");
  expect(f.fee).toBe("18000");
  expect(f.from).toBe("assignment");
  // A buyer's agreed price still comes first, and leaves the fee to the difference.
  expect(outcomeDraft(deal(), signed)).toMatchObject({ price: "312000", fee: "" });
  // No assignment, or one that only says contract plus the Settings default fee: blank, as before.
  expect(outcomeDraft(noAgreed, {})).toMatchObject({ price: "", fee: "", from: "" });
  const setting = deal({ investors: noAgreed.investors, assignmentFee: 30000, assignmentFeeSource: "setting" });
  expect(outcomeDraft(setting, { assignment: { fields: { totalPrice: 330000 } } })).toMatchObject({ price: "", fee: "" });
  // A closed deal with nothing recorded can record it, starting from the assignment.
  const html = renderToStaticMarkup(<DealModal offer={{ ...offer(deal({ stage: "closed", investors: noAgreed.investors })), ...signed }} settings={{}}
    onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />);
  expect(html).toContain("Record who bought it");
});

// Audit 2026-12-10 CG-3: 7 closed deals, 3 with an outcome, 0 with a price.
// A sale saved with no price looked finished on the deal ("Sold to Oak Tran ·
// closed Nov 5"), so nothing asked for the number.
test("a closed deal with no sale price says the price is missing and asks for it", () => {
  const noPrice = deal({ stage: "closed", outcome: { buyerContactId: "b-oak", buyerName: "Oak Tran", price: null, fee: null, closedAt: "2026-11-05" } });
  const html = render(offer(noPrice));
  expect(html).toContain("No sale price yet");
  expect(html).toContain("Add what the buyer paid");
  // A recorded price asks for nothing.
  const priced = deal({ stage: "closed", outcome: { buyerContactId: "b-oak", buyerName: "Oak Tran", price: 312000, fee: 12000, closedAt: "2026-11-05" } });
  expect(render(offer(priced))).not.toContain("No sale price yet");
  // Nor does a deal still under contract.
  expect(render(offer(deal({ stage: "under_contract" })))).not.toContain("No sale price yet");
  // Closed with nothing recorded at all says it too.
  expect(render(offer(deal({ stage: "closed" })))).toContain("No sale price yet");
  // The Deals list rows use the same test, so the missing ones show without opening each deal.
  expect(noSalePrice(noPrice)).toBe(true);
  expect(noSalePrice(priced)).toBe(false);
  expect(noSalePrice(deal({ stage: "under_contract" }))).toBe(false);
});
