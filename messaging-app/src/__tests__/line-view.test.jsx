import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildLine } from "@shared/line.js";
import { EverSent, LineBody } from "../LineView.jsx";
import { annotateCurrent } from "@shared/current-offer.js";
import { offerStats } from "../offer-stats.js";

const NOW = Date.parse("2026-09-29T18:00:00Z");

test("Results shows what buyers paid, and leaves out the to-do lists and job logs it used to open with", () => {
  const data = buildLine({
    now: NOW,
    month: [{ key: "offered", side: "agent", label: "Offered", count: 150, machine: 100 }],
    offers: [{ id: "o1", address: "12 Elm St, Renton, WA", status: "sent", nextFollowUp: { kind: "none", label: "None scheduled", reason: "the nudges ran out" } }],
    cursors: [{ name: "dispo", at: "2026-09-28T17:00:00Z", doc: { failed: true, last: { error: "GHL 502" } } }],
    scorecards: [{ offerId: "s1", street: "1 A St", outcome: "closed", arv: 500000, allInPctOfArv: 70.7 }],
    settings: { maoPctOfArv: 75 },
  });
  const html = renderToStaticMarkup(<LineBody data={data} />);
  expect(html).toContain("What buyers paid");
  expect(html).toContain("70.7%");
  expect(html).toContain("75%");
  for (const gone of ["Leaks", "fell off with nothing scheduled", "Stations", "Waiting between", "Coverage", "Single family vs", "GHL 502", "Counting changed"]) expect(html).not.toContain(gone);
});

test("what needs another read is a closed fold, so opening Results makes one", () => {
  const fetch = globalThis.fetch;
  let reads = 0;
  globalThis.fetch = () => { reads++; return Promise.reject(new Error("no")); };
  const html = renderToStaticMarkup(<LineBody data={buildLine({ now: NOW })} />);
  globalThis.fetch = fetch;
  expect(reads).toBe(0);
  const closed = ["What happened to our offers", "Houses we lost and what they sold for", "Suggested pricing changes", "Automatic pricing accuracy"];
  for (const t of closed) expect(html).toContain(t);
  expect(html.match(/aria-expanded="false"/g)).toHaveLength(closed.length);
});

test("Results shows off-market beside listed, and who brings them", () => {
  const data = buildLine({
    now: NOW,
    offers: [
      { id: "o1", contactId: "lori", contactName: "Lori Wright", status: "sent", createdAt: "2026-09-20T00:00:00Z", sends: [{ ts: "2026-09-21T00:00:00Z" }], offMarket: { value: true, by: "you" }, deal: { stage: "under_contract" } },
      { id: "l1", contactId: "sam", status: "sent", createdAt: "2026-09-20T00:00:00Z", sends: [{ ts: "2026-09-21T00:00:00Z" }] },
    ],
  });
  const html = renderToStaticMarkup(<LineBody data={data} />);
  expect(html).toContain("Off-market vs listed");
  expect(html).toContain("Lori Wright");
  expect(html).toContain("1 under contract");
  expect(html).toContain("100%");
});

test("Results shows the houses agents brought us apart from the listings we texted about, and who brings them", () => {
  const data = buildLine({
    now: NOW,
    offers: [
      { id: "b1", contactId: "lee", contactName: "Lee K", status: "accepted", createdAt: "2026-09-02T00:00:00Z", deal: { stage: "buyer_found" },
        leadSource: { source: "agent_brought", daysToHouse: 0 } },
      { id: "h1", contactId: "sam", status: "sent", createdAt: "2026-09-20T00:00:00Z", sends: [{ ts: "2026-09-21T00:00:00Z" }], leadSource: { source: "hook" } },
    ],
  });
  const html = renderToStaticMarkup(<LineBody data={data} />);
  expect(html).toContain("How deals came to us");
  expect(html).toContain("An agent brought it");
  expect(html).toContain("Buyer committed");
  expect(html).toContain("Lee K");
  expect(html).toContain("1 with a buyer");
  expect(html).toContain("first house the same day as our first text");
});

test("Results says when new agents are drying up, and why", () => {
  const data = buildLine({
    now: NOW,
    week: [{ key: "found", count: 14 }, { key: "first_text", count: 14 }],
    cursors: [{ name: "outreach", at: "2026-09-28T17:00:00Z", doc: { last: { county: "King, WA", candidates: 6, picked: 4, imported: 1, skippedExisting: 3 } } }],
  });
  const html = renderToStaticMarkup(<LineBody data={data} />);
  expect(html).toContain("New agents are drying up");
  expect(html).toContain("under the 5 a day you set");
  expect(html).toContain("the pool is dry");
  const fine = buildLine({ now: NOW, week: [{ key: "first_text", count: 70 }] });
  expect(renderToStaticMarkup(<LineBody data={fine} />)).not.toContain("drying up");
});

test("Results shows the fee we made this month and this year, from what buyers paid", () => {
  const data = buildLine({
    now: NOW,
    offers: [{ id: "k1", status: "sent", createdAt: "2026-09-20T00:00:00Z", sends: [{ ts: "2026-09-21T00:00:00Z" }], asset: { type: "manufactured" } }],
    deals: [
      { id: "d1", address: "3 Wren Ct, Kent, WA", deal: { stage: "closed", contractPrice: 300000, stageHistory: [{ stage: "closed", ts: "2026-09-25T00:00:00Z" }],
        investors: [{ contactId: "b1", status: "committed", agreedPrice: { amount: 314000 } }] } },
      { id: "d2", address: "4 Wren Ct, Kent, WA", deal: { stage: "assigned", contractPrice: 250000, assignmentFee: 15000, stageHistory: [{ stage: "assigned", ts: "2026-09-20T00:00:00Z" }] } },
    ],
  });
  const html = renderToStaticMarkup(<LineBody data={data} />);
  expect(html).toContain("Fees we made");
  expect(html).toContain("$14,000");
  expect(html).toContain("1 deal closed this year with no fee on record");
});

// 2026-12-16: one count of "sent" and "answered" for Results and Offers, off
// the same book and the same current row on each house.
test("Results says how many offers ever went out and how many were answered, a house offered on twice counted once", () => {
  const sends = [{ ts: "2026-09-20T18:00:00Z", channels: ["sms"], results: { sms: { ok: true } } }];
  const row = (id, over) => ({ id, contactId: "a1", address: "12 Elm St, Renton, WA", cashAmount: 300000, status: "sent", createdAt: "2026-09-20T18:00:00Z", statusAt: "2026-09-20T18:00:00Z", sends, ...over });
  const book = [row("old"), row("new", { cashAmount: 310000, createdAt: "2026-09-25T18:00:00Z", statusAt: "2026-09-25T18:00:00Z" }), row("other", { contactId: "a2", address: "9 Oak St, Kent, WA", status: "passed" })];
  const html = renderToStaticMarkup(<EverSent stats={offerStats(annotateCurrent(book), { now: NOW })} />).replace(/<[^>]+>/g, "");
  expect(html).toBe("Since we started: 2 offers sent, 1 answered (50%).");
  expect(renderToStaticMarkup(<EverSent stats={offerStats([])} />)).toBe("");
});
