import { test, expect, vi, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ActiveDeals, ClosedDeals, DatesCell, DealTags, DispoCell, FellThroughDeals, MoneyCell, byStep, dealsBook } from "../DealsView.jsx";
import DealModal, { InspectionBox } from "../DealModal.jsx";
import { dealSteps } from "@shared/needs-where.js";

// 2026-11-23 audit: the Deals list says how each dispo is going, the deal
// shows the inspection call, and the tiles count only the lane on screen.
// Names and numbers are invented.
const NOW = Date.parse("2026-11-23T20:00:00Z");
const daysAgo = (n) => new Date(NOW - n * 86400000).toISOString();
const deal = (over = {}) => ({
  stage: "under_contract", createdAt: daysAgo(6), contractPrice: 400000, assignmentFee: 30000,
  investors: [], feedback: [], stageHistory: [], ...over,
});

afterEach(() => { vi.unstubAllGlobals(); });

test("the Deals list shows who a deal went to, who is on it and the best number, not three money columns", () => {
  const d = deal({
    sends: { sent: 24, lastAt: daysAgo(2) },
    blasts: [{ count: 151 }],
    investors: [
      { contactId: "a", name: "Oak", status: "evaluating", addedAt: daysAgo(1), agreedPrice: { amount: 425000 } },
      { contactId: "b", name: "Elm", status: "passed", addedAt: daysAgo(2) },
    ],
  });
  const html = renderToStaticMarkup(<DispoCell deal={d} now={NOW} />);
  expect(html).toContain("24 buyers got this deal");
  expect(html).not.toContain("151");
  expect(html).toContain("1 on it");
  expect(html).toContain("1 passed");
  expect(html).toContain("best $425K");
  expect(html).toContain("last move 1d ago");
});

test("a deal nobody has moved on for days says so on the list", () => {
  const html = renderToStaticMarkup(<DispoCell deal={deal({ createdAt: daysAgo(5) })} now={NOW} />);
  expect(html).toContain("no buyers yet");
  expect(html).toContain("text-amber-800");
});

test("contract, buyer price and fee read as one cell against the most a flipper would pay", () => {
  const over = renderToStaticMarkup(<MoneyCell deal={deal({ ceilingAtPromote: { computable: true, noFee: 410000 } })} />);
  expect(over).toContain("$400K → $430K");
  expect(over).toContain("our fee $30K");
  expect(over).toContain("$20,000 more than a flipper would pay");
  expect(renderToStaticMarkup(<MoneyCell deal={deal({ contractPrice: null, assignmentFee: null })} />)).toContain("not set");
});

test("days before the inspection ends the deal asks what you'll do, with the three answers as buttons", () => {
  const today = new Date();
  const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const soon = new Date(today.getTime() + 2 * 86400000);
  const d = deal({ inspectionDate: ymd(soon), createdAt: new Date().toISOString() });
  const html = renderToStaticMarkup(<DealModal offer={{ id: "o1", address: "12 Alder Ln, Kent, WA 98030", deal: d }} settings={{}}
    onClose={() => {}} onUpdated={() => {}} onRemoved={() => {}} />);
  expect(html).toContain("extend, ask for a lower price, go ahead or cancel");
  expect(html).toContain("No buyer has said yes.");
  expect(html).toContain("We got an extension");
  expect(html).toContain("Going ahead");
  expect(html).toContain("It fell through");
  // Far from the date it stays away.
  const later = deal({ inspectionDate: ymd(new Date(today.getTime() + 20 * 86400000)) });
  expect(renderToStaticMarkup(<InspectionBox deal={later} />)).toBe("");
});

test("the luxury Deals tiles count only luxury deals, and the Offers ones leave luxury out", () => {
  const lux = { id: "l1", lane: "luxury", deal: deal({ assignmentFee: 100000 }) };
  const flip = { id: "f1", lane: "flip", deal: deal({ assignmentFee: 20000 }) };
  const flipClosed = { id: "f2", lane: "flip", deal: deal({ stage: "closed" }) };
  const all = [lux, flip, flipClosed];
  const luxury = dealsBook(all, { only: (o) => o.lane === "luxury" });
  expect(luxury.active.map((o) => o.id)).toEqual(["l1"]);
  expect(luxury.potentialFees).toBe(100000);
  expect(luxury.closed).toHaveLength(0);
  const offers = dealsBook(all, { only: (o) => o.lane !== "luxury" });
  expect(offers.potentialFees).toBe(20000);
  expect(offers.closed).toHaveLength(1);
  expect(dealsBook(all).active).toHaveLength(2);
});

test("uploading the signed assignment hands the deal back, so its checklist line ticks on screen", async () => {
  const offer = { id: "o1", deal: deal({ checklist: { items: [] } }) };
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ok: true, document: { id: "d1" }, documents: [{ id: "d1" }], offer }), { status: 200, headers: { "content-type": "application/json" } })));
  const { uploadDealDoc } = await import("../api.js");
  const r = await uploadDealDoc("o1", { name: "a.pdf", kind: "Assignment", data: "data:application/pdf;base64,AA==" });
  expect(r.documents).toEqual([{ id: "d1" }]);
  expect(r.offer).toEqual(offer);
});

// 2026-12-05 audit (F1): a live $4M deal had no closing date and the list
// showed a dash, the same as a deal that's over.
test("on the Deals list, a live deal with no closing date says it isn't set", () => {
  expect(renderToStaticMarkup(<DatesCell deal={deal()} />)).toContain("Closing not set");
  expect(renderToStaticMarkup(<DatesCell deal={deal({ closingDate: "2026-12-20" })} />)).toContain("Dec 20");
});

// 2026-12-16 audit (DEAL-1..4): one list with both lanes, one next thing per
// row, and a tab each for what's over.
const row = (id, d, over = {}) => ({ id, address: `${id} Alder Ln, Kent, WA 98030`, contactName: "Test Agent", deal: deal(d), ...over });

test("each live deal says its one next thing, and what waits on you comes first", () => {
  const quiet = row("11", { createdAt: new Date().toISOString(), investors: [{ contactId: "a", name: "Oak", status: "committed", addedAt: new Date().toISOString() }], stage: "buyer_found", checklist: { items: [] }, closingDate: "2099-01-01" });
  const agent = row("12", { createdAt: new Date().toISOString(), inspectionDate: "2099-01-01", checklist: { items: [] } });
  const steps = dealSteps([quiet, agent], { needs: [{ offerId: "12", contactId: "c9", reason: "asked for proof of funds" }] });
  const ordered = byStep([quiet, agent], steps);
  expect(steps.get("12").you).toBe(true);
  expect(ordered.map((o) => o.id)).toEqual(["12", "11"]);
  const html = renderToStaticMarkup(<ActiveDeals rows={ordered} steps={steps} onOpen={() => {}} />);
  expect(html).toContain(steps.get("12").text);
  expect(html.indexOf("12 Alder Ln")).toBeLessThan(html.indexOf("11 Alder Ln"));
});

test("a closed deal with no recorded price asks for it on its row; one that fell through says why", () => {
  const closed = [row("1", { stage: "closed", outcome: { buyerName: "Oak Tran", price: 312000, fee: 12000, closedAt: "2026-11-05" } }), row("2", { stage: "closed" })];
  const html = renderToStaticMarkup(<ClosedDeals rows={closed} onOpen={() => {}} />);
  expect(html).toContain("$312,000");
  expect(html).toContain("Nov 5");
  expect(html.match(/Add what the buyer paid/g)).toHaveLength(1);
  const fell = renderToStaticMarkup(<FellThroughDeals rows={[row("3", { stage: "fell_through", fellThroughCode: "buyers_passed_price", fellThroughReason: "too high" })]} onOpen={() => {}} />);
  expect(fell).toContain("Buyers passed on price");
  expect(fell).toContain("Why it died");
});

test("only a luxury lot or another kind of property is tagged; an agent's house isn't", () => {
  const tag = (asset) => renderToStaticMarkup(<DealTags offer={{ id: "x", asset }} />);
  expect(tag({ type: "sfr" })).toBe("");
  expect(tag(null)).toBe("");
  expect(tag({ type: "sfr", lane: "luxury" })).toContain("Luxury");
  expect(tag({ type: "land" })).toContain("Land");
  expect(tag({ type: "land" })).not.toContain("Luxury");
});
