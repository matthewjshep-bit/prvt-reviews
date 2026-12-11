import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { DealModal } from "../DealsView.jsx";

// 2026-12-10 (PR #41 review): the Deals page's Next now puts the inspection
// decision first, so the Overview tab's count read grey while an older item
// was overdue. The count is red whenever any open item is late.
const ymd = (days) => new Date(Date.now() + days * 86400000).toISOString().slice(0, 10);
const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const render = (deal) => renderToStaticMarkup(<DealModal offer={{ id: "o1", address: "88 Juniper Way, Kent, WA 98030", contactId: "a1", deal }}
  settings={{}} onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />);
const badge = (html) => html.match(/>Overview<span class="([^"]*)"/)?.[1] || "";

test("the Overview count stays red when an item is overdue even though the inspection ending soon is what Next shows", () => {
  const deal = { stage: "under_contract", createdAt: daysAgo(5), stageHistory: [{ stage: "under_contract", ts: daysAgo(5) }],
    inspectionDate: ymd(2), investors: [], feedback: [] };
  expect(badge(render(deal))).toContain("bg-rose-100");
});

test("the Overview count is grey when nothing open is late", () => {
  const deal = { stage: "under_contract", createdAt: daysAgo(0), stageHistory: [{ stage: "under_contract", ts: daysAgo(0) }],
    inspectionDate: ymd(10), investors: [], feedback: [],
    checklist: { items: [{ id: "inspection", gate: "under_contract", label: "Inspection / feasibility done or waived", owner: "us", rule: { from: "inspection", days: 0 } }] } };
  const cls = badge(render(deal));
  expect(cls).toContain("bg-slate-100");
  expect(cls).not.toContain("bg-rose-100");
});
