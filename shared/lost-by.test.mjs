// lost-by.test.mjs — the houses we lost, and how close we were (Lessons, 2026-12-05).

import test from "node:test";
import assert from "node:assert/strict";
import { lostBy, theirNumberInNote } from "./lost-by.js";

// An offer whose number went out and then died. No street addresses: a row
// with no address is its own house, and two rows share one by a made-up label.
const lost = (id, over = {}) => ({
  id, cashAmount: 300000, status: "passed", createdAt: "2026-09-01T18:00:00Z", statusAt: "2026-09-10T18:00:00Z",
  sends: [{ ts: "2026-09-02T18:00:00Z" }],
  statusHistory: [{ status: "sent", ts: "2026-09-02T18:00:00Z" }, { status: "passed", ts: "2026-09-10T18:00:00Z" }],
  ...over,
});
const sold = (price, at = "2026-10-20") => ({ soldAfter: { price, at } });

test("a house that sold 6% over our number counts as lost within 10%", () => {
  const r = lostBy([lost("o1", sold(318000))]);
  assert.equal(r.n, 1);
  assert.deepEqual(r.rows[0], { id: "o1", address: lost("o1").address || "", ours: 300000, oursIs: "offer", theirs: 318000, source: "sold", gapPct: 6, month: "2026-09", grade: null });
  assert.equal(r.within10, 1);
  assert.equal(r.within5, 0, "6% is not within 5%");
  assert.equal(r.within10Pct, 100);
  assert.equal(r.medianGapPct, 6);
});

test("a pass with no sale and no number of theirs is left out", () => {
  const r = lostBy([lost("o1"), lost("o2", { status: "we_passed", statusNote: "turnkey per the agent" })]);
  assert.equal(r.n, 0);
  assert.deepEqual(r.rows, []);
  assert.equal(r.medianGapPct, null);
  assert.equal(r.within5Pct, null);
});

test("a pass note that opens with their number is read as their number", () => {
  assert.equal(theirNumberInNote("Their number ($612,500) is more than 10% over the most we'd pay ($540,000) — filed as a pass."), 612500);
  assert.equal(theirNumberInNote("Their number ($405,000) is over the most we'd pay ($380,000) after we already came back — filed as a pass."), 405000);
  assert.equal(theirNumberInNote("their number ($99,999.50) is over"), 100000);
  assert.equal(theirNumberInNote("We passed. Their number ($500,000) was high."), 0, "only a note that opens with it");
  assert.equal(theirNumberInNote("Their number is too high"), 0);
  assert.equal(theirNumberInNote(""), 0);
  assert.equal(theirNumberInNote(null), 0);

  const note = "Their number ($345,000) is more than 10% over the most we'd pay ($300,000) — filed as a pass.";
  const r = lostBy([lost("o1", { statusHistory: [{ status: "sent", ts: "2026-09-02T18:00:00Z" }, { status: "passed", ts: "2026-09-10T18:00:00Z", note }] })]);
  assert.equal(r.rows[0].theirs, 345000);
  assert.equal(r.rows[0].source, "pass_note");
  assert.equal(r.rows[0].gapPct, 15);
  // The same note kept only as the status note reads the same.
  assert.equal(lostBy([lost("o2", { statusNote: note })]).rows[0].theirs, 345000);
});

test("what the house sold for comes ahead of the agent's number", () => {
  const r = lostBy([lost("o1", { ...sold(330000), counter: { amount: 360000, at: "2026-09-05T18:00:00Z" } })]);
  assert.equal(r.rows[0].source, "sold");
  assert.equal(r.rows[0].theirs, 330000);
});

test("the agent's number is whichever they said last: a counter, or the number in a pass note", () => {
  const counterFirst = lost("o1", { counter: { amount: 330000, at: "2026-09-05T18:00:00Z" },
    statusHistory: [{ status: "sent", ts: "2026-09-02T18:00:00Z" }, { status: "countered", amount: 330000, ts: "2026-09-05T18:00:00Z" },
      { status: "passed", ts: "2026-09-10T18:00:00Z", note: "Their number ($315,000) is over the most we'd pay ($300,000) after we already came back — filed as a pass." }] });
  assert.deepEqual([lostBy([counterFirst]).rows[0].theirs, lostBy([counterFirst]).rows[0].source], [315000, "pass_note"]);
  const counterOnly = lost("o2", { counter: { amount: 345000, at: "2026-09-05T18:00:00Z" } });
  assert.deepEqual([lostBy([counterOnly]).rows[0].theirs, lostBy([counterOnly]).rows[0].source], [345000, "counter"]);
});

test("our number is the engine's walk-away where it recorded one over the cash offer, else the cash offer", () => {
  const engine = lost("o1", { cashAmount: 280000, engineWalkAway: 300000, autoUnderwrite: { basis: "engine", grade: "A" }, ...sold(309000) });
  const r = lostBy([engine]);
  assert.equal(r.rows[0].ours, 300000);
  assert.equal(r.rows[0].oursIs, "walk_away");
  assert.equal(r.rows[0].gapPct, 3);
  assert.equal(r.rows[0].grade, "A");
  // A full document carries it on pricing, and its sale on the price watch.
  const full = lost("o2", { cashAmount: 280000, pricing: { live: true, grade: "B", walkAway: 300000 }, priceWatch: { sold: { price: 330000, at: "2026-10-20" } } });
  assert.deepEqual([lostBy([full]).rows[0].ours, lostBy([full]).rows[0].theirs, lostBy([full]).rows[0].grade], [300000, 330000, "B"]);
});

test("a house still open on another row, a deal, or a number that never went out is not lost", () => {
  const stillOpen = [lost("o1", { address: "House A", ...sold(318000) }),
    lost("o2", { address: "House A", status: "countered", createdAt: "2026-09-20T18:00:00Z", sends: [{ ts: "2026-09-21T18:00:00Z" }], statusHistory: [{ status: "sent", ts: "2026-09-21T18:00:00Z" }] })];
  assert.equal(lostBy(stillOpen).n, 0);
  const fellThrough = lost("o3", { ...sold(318000), deal: { stage: "fell_through" } });
  assert.equal(lostBy([fellThrough]).n, 0, "a deal that fell through is the post-mortems'");
  const neverSent = lost("o4", { status: "we_passed", sends: [], statusHistory: [{ status: "we_passed", ts: "2026-09-10T18:00:00Z" }], ...sold(318000) });
  assert.equal(lostBy([neverSent]).n, 0);
  const draft = lost("o5", { status: "draft", ...sold(318000) });
  assert.equal(lostBy([draft]).n, 0);
});

test("one house is one row: our last number on it, and the sale off any of its rows", () => {
  const rows = [
    lost("o1", { address: "House B", cashAmount: 280000, ...sold(320000) }),
    lost("o2", { address: "House B", cashAmount: 300000, createdAt: "2026-09-15T18:00:00Z", sends: [{ ts: "2026-09-16T18:00:00Z" }],
      statusHistory: [{ status: "sent", ts: "2026-09-16T18:00:00Z" }, { status: "passed", ts: "2026-09-20T18:00:00Z" }] }),
  ];
  const r = lostBy(rows);
  assert.equal(r.n, 1);
  assert.deepEqual([r.rows[0].id, r.rows[0].ours, r.rows[0].theirs], ["o2", 300000, 320000]);
});

test("the summary counts within 5% and 10%, the median gap, and splits by month and by grade", () => {
  const r = lostBy([
    lost("a", sold(303000)),                                     // +1%
    lost("b", sold(324000)),                                     // +8%
    lost("c", { ...sold(390000), createdAt: "2026-10-01T18:00:00Z", sends: [{ ts: "2026-10-02T18:00:00Z" }], statusHistory: [] }), // +30%
    lost("d", { ...sold(285000), engineWalkAway: 300000, autoUnderwrite: { basis: "engine", grade: "A" } }), // −5%
  ]);
  assert.equal(r.n, 4);
  // The bands count a gap over ours by no more than 5% / 10%: d went 5% under
  // ours, so it is in atOrUnder and in neither band.
  assert.equal(r.within5, 1);
  assert.equal(r.within10, 2);
  assert.equal(r.within5Pct, 25);
  assert.equal(r.within10Pct, 50);
  assert.equal(r.medianGapPct, 4.5);
  assert.equal(r.atOrUnder, 1);
  assert.deepEqual(r.sources, { sold: 4, counter: 0, pass_note: 0 });
  assert.deepEqual(r.byMonth.map((m) => [m.month, m.n, m.within10]), [["2026-09", 3, 2], ["2026-10", 1, 0]]);
  assert.deepEqual(r.byGrade.map((g) => [g.grade, g.n, g.medianGapPct]), [["A", 1, -5]]);
  assert.deepEqual(r.rows.map((x) => x.id), ["a", "d", "b", "c"], "closest first, over or under");
});

// Review, 2026-12-05: three ways the first cut misread a house.

test("a house that sold far under our number is not counted as a close miss", () => {
  const r = lostBy([lost("o1", sold(225000))]); // 25% under ours
  assert.equal(r.rows[0].gapPct, -25);
  assert.equal(r.within5, 0, "a sale 25% under ours is not within 5%");
  assert.equal(r.within10, 0);
  assert.equal(r.within5Pct, 0);
  assert.equal(r.within10Pct, 0);
  assert.equal(r.atOrUnder, 1, "it went at or under our number");
  // At our number exactly: lost to something other than price, not by a margin.
  const atOurs = lostBy([lost("o2", sold(300000))]);
  assert.deepEqual([atOurs.within5, atOurs.within10, atOurs.atOrUnder], [0, 0, 1]);
});

test("a house the agent is still countering on a row we never sent is not lost", () => {
  // The bot files the agent's number as a counter even on a row whose number
  // never went out (offer-stage.js), so that row fails wasSent and is still live.
  const deadSent = lost("o1", { address: "House C", ...sold(318000) });
  const theirCounter = {
    id: "o2", address: "House C", cashAmount: 300000, status: "countered", createdAt: "2026-09-12T18:00:00Z", statusAt: "2026-09-14T18:00:00Z",
    counter: { amount: 330000, at: "2026-09-14T18:00:00Z" },
    statusHistory: [{ status: "countered", amount: 330000, ts: "2026-09-14T18:00:00Z" }],
  };
  assert.equal(lostBy([deadSent, theirCounter]).n, 0);
  // A row priced again that never went out, with nothing from the agent on it,
  // says nothing to them: it does not hold the house open.
  const unsentReprice = { id: "o3", address: "House C", cashAmount: 310000, status: "new", createdAt: "2026-09-12T18:00:00Z" };
  assert.equal(lostBy([deadSent, unsentReprice]).n, 1);
  // A number we only texted is out, and holds it open until it dies.
  const floated = { ...unsentReprice, floatSentAt: "2026-09-13T18:00:00Z" };
  assert.equal(lostBy([deadSent, floated]).n, 0);
});

test("an offer raised by hand above the engine's walk-away is measured from the raised number", () => {
  // A hand revise keeps pricing.walkAway ({...existing, ...fresh}) when Matt
  // raises the cash offer over it: our offer was above what it sold for.
  const r = lostBy([lost("o1", { cashAmount: 320000, engineWalkAway: 300000, ...sold(318000) })]);
  assert.equal(r.rows[0].ours, 320000);
  assert.equal(r.rows[0].oursIs, "offer");
  assert.equal(r.rows[0].gapPct, -0.6);
  assert.equal(r.within10, 0, "it went under our number, so it was not lost on price");
  assert.equal(r.atOrUnder, 1);
});

// Audit 2026-12-10 (L4, L6): the report was blind to the engine era and read a misread counter as a loss.

test("a counter at or under our offer is not read as the number we lost by", () => {
  // The model filed our own number (or under it) as their counter, then the house died.
  const misread = lost("o1", { counter: { amount: 290000, at: "2026-09-05T18:00:00Z" },
    statusHistory: [{ status: "sent", ts: "2026-09-02T18:00:00Z" }, { status: "countered", amount: 290000, ts: "2026-09-05T18:00:00Z" }, { status: "passed", ts: "2026-09-10T18:00:00Z" }] });
  const r = lostBy([misread]);
  assert.equal(r.n, 0, "not a house lost at or under our number");
  assert.equal(r.atOrUnder, 0);
  assert.equal(r.counterAtOrUnder, 1, "left out, and said so");
  // Their earlier number still counts when a later "counter" sits at ours.
  const note = "Their number ($345,000) is more than 10% over the most we'd pay ($300,000) — filed as a pass.";
  const both = lost("o2", { counter: { amount: 300000, at: "2026-09-09T18:00:00Z" },
    statusHistory: [{ status: "sent", ts: "2026-09-02T18:00:00Z" }, { status: "passed", ts: "2026-09-05T18:00:00Z", note }] });
  const r2 = lostBy([both]);
  assert.deepEqual([r2.rows[0].theirs, r2.rows[0].source, r2.counterAtOrUnder], [345000, "pass_note", 0]);
  // A sale under ours is still a sale.
  assert.equal(lostBy([lost("o3", sold(290000))]).atOrUnder, 1);
});

test("a house the engine priced in the shadow shows its grade and walk-away beside what it went for", () => {
  const offer = lost("o1", { address: "12 Fir Ln, Kent, WA 98030", ...sold(330000) });
  const engineByHouse = new Map([["12firln", { grade: "B", walkAway: 310000 }]]);
  const r = lostBy([offer], { engineByHouse });
  assert.equal(r.rows[0].ours, 300000, "ours is still what we offered: the shadow number never went");
  assert.equal(r.rows[0].grade, "B");
  assert.deepEqual(r.rows[0].engine, { grade: "B", walkAway: 310000, gapPct: 6.5 });
  assert.deepEqual([r.engine.n, r.engine.within10, r.engine.medianGapPct], [1, 1, 6.5]);
  assert.deepEqual(r.byGrade.map((g) => [g.grade, g.n]), [["B", 1]]);
  // Without the house's record it reads as before.
  assert.equal(lostBy([offer]).rows[0].engine, undefined);
  assert.equal(lostBy([offer]).engine.n, 0);
});

test("a house the engine priced whose number never went out is counted on its own line, not as lost", () => {
  const note = "Their number ($345,000) is more than 10% over the most we'd pay ($300,000) — filed as a pass.";
  const neverSent = { id: "o1", address: "12 Fir Ln, Kent, WA 98030", cashAmount: 290000, status: "we_passed", createdAt: "2026-11-20T18:00:00Z",
    statusAt: "2026-11-22T18:00:00Z", statusNote: note, statusHistory: [{ status: "we_passed", ts: "2026-11-22T18:00:00Z", note }],
    snapshot: { engine: { grade: "A", arv: 600000, rehab: 90000, open: 290000, walkAway: 300000 } } };
  const r = lostBy([neverSent]);
  assert.equal(r.n, 0, "lost-by counts only houses whose number went out");
  assert.deepEqual([r.engineUnsent.n, r.engineUnsent.medianGapPct, r.engineUnsent.within10], [1, 15, 0]);
  // From the house's record when the row carries no read (a lean row).
  const lean = { ...neverSent, snapshot: undefined };
  assert.equal(lostBy([lean]).engineUnsent.n, 0);
  assert.equal(lostBy([lean], { engineByHouse: new Map([["12firln", { grade: "A", walkAway: 300000 }]]) }).engineUnsent.n, 1);
  // Still open, or with nothing of theirs: not on the line.
  assert.equal(lostBy([{ ...neverSent, status: "new", statusNote: "", statusHistory: [] }]).engineUnsent.n, 0);
});
