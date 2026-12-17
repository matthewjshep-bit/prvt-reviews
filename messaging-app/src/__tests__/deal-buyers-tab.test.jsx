import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import DealModal from "../DealModal.jsx";
import { splitBuyers } from "../DealBuyers.jsx";

// 2026-11-23 audit (D6): one Buyers tab. The package, the feedback page and
// what buyers said it's worth sat on Terms & paperwork, and the deal always
// opened on the checklist, even while it was being shopped. Names invented.
const deal = (over = {}) => ({
  stage: "under_contract", createdAt: "2026-11-20T18:00:00.000Z", contractPrice: 400000, assignmentFee: 30000,
  investors: [{ contactId: "b1", name: "Oak Tran", status: "evaluating", addedAt: "2026-11-21T18:00:00.000Z", agreedPrice: { amount: 415000 } }],
  showing: { rsvps: [{ contactId: "b1", status: "coming", at: "2026-11-22T18:00:00.000Z" }] },
  feedback: [], stageHistory: [], ...over,
});
const render = (d) => renderToStaticMarkup(<DealModal offer={{ id: "o1", address: "12 Alder Ln, Kent, WA 98030", deal: d }} settings={{}}
  onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />);

test("a deal being shopped opens on its buyers, with Find buyers, the buyer page and the walkthrough", () => {
  const html = render(deal());
  expect(html).toMatch(/aria-selected="true"[^>]*>Buyers/);
  expect(html).toContain("Find buyers");
  expect(html).toContain("Buyer page");
  expect(html).toContain("Add a buyer&#x27;s number");
  expect(html).toMatch(/aria-label="Walkthrough: Oak Tran"[^>]*>.*?<option value="coming" selected="">/);
  expect(html).toContain("agreed $415K");
});

test("once a buyer is found the deal opens on the checklist", () => {
  expect(render(deal({ stage: "buyer_found" }))).toMatch(/aria-selected="true"[^>]*>Closing/);
});

// 2026-12-05 audit (UX-2): a buyer's counter on a live deal was held for a
// person and the deal never said so. The Buyers tab marks the buyer and puts
// the reply box under them; nothing sends until Send. Words invented.
test("a buyer's held counter shows beside them on the Buyers tab, with the reply box", () => {
  const held = { id: "x1", party: "investor", status: "draft", contactId: "b1", intent: "price_pushback", reply: "Let me check with the seller and get back to you.",
    inbound: "Would you take 380?", createdAt: "2026-11-22T18:00:00.000Z", autoSend: { reason: "needs a person: a price pushback is a person's call" }, actions: [] };
  const html = renderToStaticMarkup(<DealModal offer={{ id: "o1", address: "12 Alder Ln, Kent, WA 98030", deal: deal() }} settings={{}} heldDrafts={[held]}
    onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />);
  expect(html).toContain("Buyer replied: held");
  expect(html).toContain("Would you take 380?");
  expect(html).toContain("Let me check with the seller and get back to you.");
  expect(html).toMatch(/<textarea id="held-reply-x1"/);
  expect(html).toMatch(/<\/svg> (<!-- -->)?Send</);
  // A deal past buyer found opens on Buyers while a buyer's reply is held.
  expect(renderToStaticMarkup(<DealModal offer={{ id: "o1", address: "12 Alder Ln, Kent, WA 98030", deal: deal({ stage: "buyer_found" }) }} settings={{}} heldDrafts={[held]}
    onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />)).toMatch(/aria-selected="true"[^>]*>Buyers/);
  // Nobody held: no marker.
  expect(render(deal())).not.toContain("Buyer replied: held");
});

// 2026-12-16 audit (DEAL-8): passed buyers sat among the live ones, 14 of 22
// rows on one deal.
test("passed buyers are folded away, except one whose reply is waiting for you", () => {
  const d = deal({ investors: [
    { contactId: "b1", name: "Oak Tran", status: "evaluating" }, { contactId: "b2", name: "Elm Ruiz", status: "passed" },
    { contactId: "b3", name: "Fir Osei", status: "passed" }, { contactId: "b4", name: "Yew Park", status: "soft_commit" }] });
  expect(splitBuyers(d).on.map((i) => i.name)).toEqual(["Yew Park", "Oak Tran"]);
  expect(splitBuyers(d).passed).toHaveLength(2);
  const back = splitBuyers(d, [{ contactId: "b3" }]);
  expect(back.on.map((i) => i.name)).toEqual(["Fir Osei", "Yew Park", "Oak Tran"]);
  expect(back.passed.map((i) => i.name)).toEqual(["Elm Ruiz"]);
  expect(render(d)).toMatch(/<details[^>]*><summary[^>]*>Passed (<!-- -->)?2/);
});
