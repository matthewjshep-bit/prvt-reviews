// offers-page-numbers.test.jsx — the Offers page counts what it says (audit
// 2026-12-05, UX-4/5/6). Display only: nothing here changes what the
// machine sends or how heat is decided.
//
//   - Reply rate read 35% where the house rule (wasSent) gives 64%: it
//     counted every house we passed on before our number went as "sent".
//   - Live deals said "2" with $200K of fees at stake and no money on it.
//   - Hot opened on flags weeks old, sorted by when the offer was made.
//   - Needs you ignored which house the bot passes first.
//   - The GHL strip called Matt's own Needs Matt cards "old stages".
import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import OffersHistory from "../OffersHistory.jsx";
import PipelineStrip from "../PipelineStrip.jsx";
import { defaultSortFor, heatedAt, needsOrder } from "../offer-tabs.js";
import { compareBy } from "../ui.jsx";

const DAY = 86400000;
const ago = (d) => new Date(Date.now() - d * DAY).toISOString();
const ahead = (h) => new Date(Date.now() + h * 3600000).toISOString();
const sentOk = () => [{ ts: ago(9), channels: ["sms"], docs: ["pdf"], results: { sms: { ok: true } } }];
let n = 0;
const row = (id, over = {}) => ({
  id, contactId: `agent-${id}`, contactName: `Agent ${++n}`, address: `${100 + n} Sample Ln, Testville, WA`,
  cashAmount: 300000, createdAt: ago(10), statusAt: ago(9), ...over,
});
const render = (rows) => renderToStaticMarkup(<OffersHistory initialOffers={rows} onDeal={() => {}} />);
const order = (html) => [...html.matchAll(/data-offer-row="([^"]+)"/g)].map((m) => m[1]);

test("the reply rate counts only offers whose number went out, not houses we passed on before it did", () => {
  const html = render([
    row("went-quiet", { status: "sent", sends: sentOk() }),
    row("countered", { status: "countered", sends: sentOk() }),
    row("they-passed", { status: "passed", sends: sentOk() }),
    // Passed on before our number ever went: never in front of the agent.
    row("passed-unsent-1", { status: "we_passed" }),
    row("passed-unsent-2", { status: "we_passed" }),
    row("passed-unsent-3", { status: "we_passed" }),
  ]);
  expect(html).toContain("2 answered of 3 sent");
  expect(html).toContain(">67%<");
  expect(html).not.toContain(">33%<");
});

test("Live deals shows the fees at stake beside the count, the same sum Deals calls potential fees", () => {
  const html = render([
    row("deal-a", { status: "accepted", deal: { stage: "under_contract", assignmentFee: 150000 } }),
    row("deal-b", { status: "accepted", deal: { stage: "buyer_found", assignmentFee: 50000 } }),
    row("deal-closed", { status: "accepted", deal: { stage: "closed", assignmentFee: 30000 } }),
  ]);
  expect(html).toContain("2 · $200K fees");
});

test("Hot reads the newest heat first and says how long each has been hot", () => {
  const html = render([
    // Made two days ago, flagged six weeks ago.
    row("hot-long-ago", { status: "sent", sends: sentOk(), createdAt: ago(2), hot: { at: ago(43), by: "operator" } }),
    // Made two months ago, flagged yesterday.
    row("hot-yesterday", { status: "sent", sends: sentOk(), createdAt: ago(60), hot: { at: ago(1.2), by: "operator" } }),
  ]);
  expect(order(html)).toEqual(["hot-yesterday", "hot-long-ago"]);
  expect(html).toContain("hot 6w");
  expect(html).toContain("hot 1d");
});

test("Needs you reads the house the bot passes soonest first, then the one longest on the list", () => {
  const rows = [
    row("no-pass-new", { status: "sent", needsMatt: { kind: "yes", landedAt: ago(1) } }),
    row("passes-later", { status: "draft", needsMatt: { kind: "price", landedAt: ago(2), passAt: ahead(30) } }),
    row("no-pass-old", { status: "sent", needsMatt: { kind: "paper", landedAt: ago(5) } }),
    row("passes-soon", { status: "draft", needsMatt: { kind: "price", landedAt: ago(3), passAt: ahead(2) } }),
  ];
  const sort = defaultSortFor("needs");
  expect(sort).toEqual({ key: "needs", dir: "asc" });
  const sorted = [...rows].sort(compareBy(sort.key, sort.dir, (o) => needsOrder(o)));
  expect(sorted.map((o) => o.id)).toEqual(["passes-soon", "passes-later", "no-pass-old", "no-pass-new"]);
  // The other views keep their own order; Hot reads heat, newest first, and
  // Draft the newest draft first (2026-12-10, offer-tabs.test.jsx).
  expect(defaultSortFor("hot")).toEqual({ key: "heat", dir: "desc" });
  expect(defaultSortFor("draft")).toEqual({ key: "drafted", dir: "desc" });
  expect(defaultSortFor("sent")).toBe(null);
  expect(heatedAt(row("cold", { status: "sent", sends: sentOk() }))).toBe(null);
});

test("Needs Matt cards are counted as Needs Matt, not old stages", () => {
  const data = { ok: true, mode: "on", ghl: { tier2: 5, tier1: 2, offerOut: 3, contract: 1, needsMatt: 4, old: 1, closed: 0 }, plan: { counts: {} } };
  const html = renderToStaticMarkup(<PipelineStrip initialData={data} onNeeds={() => {}} />);
  expect(html).toMatch(/<button[^>]*title="[^"]*Needs Matt[^"]*"[^>]*>.*?Needs Matt.*?>4</);
  expect(html).toContain("1 in old stages");
  expect(html).not.toContain("5 in old stages");
});
