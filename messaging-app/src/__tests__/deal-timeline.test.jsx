import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import DealTimeline from "../DealTimeline.jsx";
import DealParties from "../DealParties.jsx";
import { resolveParties } from "@shared/deal-parties.js";

const daysAgo = (n) => new Date(Date.now() - n * 86400000).toISOString();
const OFFER = {
  id: "o1", contactId: "agent-1", contactName: "Mick Walls", address: "3511 NE 153rd St, Lake Forest Park, WA",
  deal: { stage: "under_contract", createdAt: daysAgo(5), stageHistory: [{ stage: "under_contract", ts: daysAgo(5) }], investors: [],
    checklist: { items: [
      { id: "psa_signed", gate: "under_contract", label: "Purchase & sale signed by both sides", owner: "us", rule: { from: "contract", days: 0 }, done: true },
      { id: "earnest_money", gate: "under_contract", label: "Earnest money to title", owner: "us", rule: { from: "contract", days: 3 } },
      { id: "recorded", gate: "assigned", label: "Recorded, assignment fee received", owner: "title", rule: { from: "closing", days: 0 } },
    ] } },
};

test("the to-do list shows what's open now with late items flagged, and folds what comes later and what's done", () => {
  const html = renderToStaticMarkup(<DealTimeline offer={OFFER} parties={resolveParties(OFFER, {})} onUpdated={() => {}} />);
  expect(html).toContain("To do before closing");
  expect(html).toContain("Earnest money to title");
  expect(html).toContain("2d overdue");
  expect(html).toContain("bg-rose-100");
  const open = html.slice(0, html.indexOf("<details"));
  expect(open).not.toContain("Recorded, assignment fee received");
  expect(open).not.toContain("Purchase &amp; sale signed");
  expect(html).toMatch(/<summary[^>]*>Later (<!-- -->)?1/);
  expect(html).toMatch(/<summary[^>]*>Done (<!-- -->)?1/);
  expect(html).toContain("Add a to-do");
});

test("a closed deal's list isn't red with things nobody owes any more", () => {
  const html = renderToStaticMarkup(<DealTimeline offer={{ ...OFFER, deal: { ...OFFER.deal, stage: "closed" } }} parties={{}} onUpdated={() => {}} />);
  expect(html).not.toContain("overdue");
  expect(html).not.toContain("Add a to-do");
  expect(html).toMatch(/<summary[^>]*>Not ticked off (<!-- -->)?2/);
});

test("the parties say who's filled in from the offer and what's still missing", () => {
  const html = renderToStaticMarkup(<DealParties offer={OFFER} settings={{ psa: { titleCompany: "Ticor Title" } }} onUpdated={() => {}} />);
  expect(html).toContain("Seller&#x27;s agent");
  expect(html).toContain("Mick Walls");
  expect(html).toContain("from the offer");
  expect(html).toContain("Ticor Title");
  expect(html).toContain("from your contract settings");
  // Nobody named yet: one line to add them, not a row each.
  expect(html).not.toContain("not set");
  expect(html).toMatch(/Add (<!-- -->)?the buyer&#x27;s agent, a lender or the buyer/);
});

import DealAccess from "../DealAccess.jsx";

test("access says what the bot will tell buyers, and nothing recorded means it will only say it'll confirm", () => {
  const none = renderToStaticMarkup(<DealAccess offer={OFFER} onUpdated={() => {}} />);
  expect(none).toContain("Does anyone live there?");
  expect(none).toContain("Tenant-occupied");
  expect(none).toContain("never that it&#x27;s open or vacant");
  const lived = renderToStaticMarkup(<DealAccess offer={{ ...OFFER, deal: { ...OFFER.deal, access: { occupancy: "tenant_occupied", method: "appointment", noticeHours: 24 } } }} onUpdated={() => {}} />);
  expect(lived).toContain("no drive-bys, no knocking");
  expect(lived).toContain('aria-checked="true"');
});
