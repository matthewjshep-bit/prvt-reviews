import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import DealModal from "../DealModal.jsx";

// 2026-12-10 (PR #41 review): the Deals page's Next now puts the inspection
// decision first, so the Closing tab's count read grey while an older item
// was overdue. The count is red whenever any open item is late.
const ymd = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const render = (deal) => renderToStaticMarkup(<DealModal offer={{ id: "o1", address: "88 Juniper Way, Kent, WA 98030", contactId: "a1", deal }}
  settings={{}} onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />);
const badge = (html) => html.match(/>Closing<span [^>]*class="([^"]*)"/)?.[1] || "";

test("the Closing count stays red when an item is overdue even though the inspection ending soon is what Next shows", () => {
  const deal = { stage: "under_contract", createdAt: daysAgo(5), stageHistory: [{ stage: "under_contract", ts: daysAgo(5) }],
    inspectionDate: ymd(2), investors: [], feedback: [] };
  expect(badge(render(deal))).toContain("bg-rose-100");
});

test("the Closing count is grey when nothing open is late", () => {
  const deal = { stage: "under_contract", createdAt: daysAgo(0), stageHistory: [{ stage: "under_contract", ts: daysAgo(0) }],
    inspectionDate: ymd(10), investors: [], feedback: [],
    checklist: { items: [{ id: "inspection", gate: "under_contract", label: "Inspection / feasibility done or waived", owner: "us", rule: { from: "inspection", days: 0 } }] } };
  const cls = badge(render(deal));
  expect(cls).toContain("bg-slate-100");
  expect(cls).not.toContain("bg-rose-100");
});

test("an assigned deal still shows its next step and what's left before closing", () => {
  const html = render({ stage: "assigned", createdAt: daysAgo(20), stageHistory: [{ stage: "under_contract", ts: daysAgo(20) }, { stage: "assigned", ts: daysAgo(1) }],
    closingDate: ymd(9), investors: [], feedback: [], outcome: { buyerName: "Oak Tran", price: null },
    checklist: { items: [{ id: "recorded", gate: "assigned", label: "Recorded, assignment fee received", owner: "title", rule: { from: "closing", days: 0 } }] } });
  expect(badge(html)).toContain("bg-slate-100");
  expect(html).toMatch(/Next:<\/span> (<!-- -->)?Add what the buyer paid/);
  expect(html).not.toContain("How it went");
  // It has its buyer, so there are no deal texts to stop.
  expect(html).not.toContain("Stop texts");
});
