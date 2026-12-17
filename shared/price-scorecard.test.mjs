// price-scorecard.test.mjs — the offer engine's scorecard: how close to Matt, how close to the market.

import test from "node:test";
import assert from "node:assert/strict";
import { outcomeOf, measure, scorecard, graduated, scorecardLine, BARS } from "./price-scorecard.js";

const NOW = Date.parse("2026-11-20T03:00:00Z");
const day = (n) => new Date(NOW - n * 86400000).toISOString();

test("the outcome is the number a person stood behind, the seller's lowest counter, a yes, and the sale", () => {
  const offers = [
    { id: "m1", address: "4417 Somerset Ln, Everett, WA 98203", cashAmount: 310000, autoUnderwrite: { basis: "bricked", leadSource: "agent_brought" }, status: "sent", sends: [{ ts: day(9) }], createdAt: day(10), updatedAt: day(9) },
    { id: "h1", address: "4417 Somerset Lane, Everett WA", cashAmount: 335000, approved: { by: "publish", at: day(5) }, autoUnderwrite: { skeleton: true },
      calc: { inputs: { arv: 600000, repairs: 90000 } }, status: "countered", createdAt: day(6), updatedAt: day(4),
      statusHistory: [{ status: "countered", amount: 365000, ts: day(4) }, { status: "countered", amount: 352000, ts: day(3) }],
      priceWatch: { sold: { price: 371000, at: "2026-11-15" } } },
    { id: "x", address: "99 Other St, Everett, WA", cashAmount: 1 },
  ];
  const o = outcomeOf({ address: "4417 Somerset Ln, Everett, WA 98203", offers });
  assert.deepEqual(o.offerIds, ["m1", "h1"]);
  assert.equal(o.mattNumber, 335000);
  assert.equal(o.mattArv, 600000);
  assert.equal(o.mattRehab, 90000);
  assert.equal(o.machineSent, 310000, "the machine's sent number, with nobody behind it");
  assert.equal(o.sellerLowest, 352000);
  assert.equal(o.agreed, false);
  assert.deepEqual(o.sold, { price: 371000, at: "2026-11-15" });
  assert.equal(o.leadSource, "agent_brought");
  assert.equal(outcomeOf({ address: "1 Nowhere Rd", offers }), null);
});

test("Matt's 75% and our 70% are compared at one formula", () => {
  // Matt priced 335k off ARV 600k / rehab 90k (≈ 75% − rehab − fee). At OUR formula his inputs give
  // 0.7 × 600k − 90k − 15k = 315k; an engine walk-away of 315k is right on him, not 6% low.
  const m = measure({ v2: { arv: 600000, rehab: 90000, walkAway: 315000, grade: "A", at: day(5) }, outcome: { mattArv: 600000, mattRehab: 90000 } });
  assert.equal(m.walkVsMatt, 1);
  assert.equal(m.arvGap, 0);
  assert.equal(m.rehabBelow, false);
  assert.equal(m.overMatt, false);
});

test("priced over what it sold for counts high", () => {
  const m = measure({ v2: { arv: 600000, rehab: 90000, walkAway: 400000, grade: "A", at: day(5) }, outcome: { sold: { price: 371000 } } });
  assert.equal(m.overSold, true);
  const card = scorecard([{ v2: { arv: 600000, rehab: 90000, walkAway: 400000, grade: "A", at: day(5) }, outcome: { sold: { price: 371000 } } }], { now: NOW });
  assert.equal(card.byGrade.A.overSold, 1);
  assert.ok(card.ready.A.missing.some((x) => /1 over what the house sold for/.test(x)));
});

test("under 20 houses a grade isn't ready", () => {
  const rec = (i, over = {}) => ({ v2: { arv: 600000, rehab: 95000, walkAway: 310000, grade: "A", triage: "workable", at: day(i % 25) }, outcome: { mattArv: 610000, mattRehab: 90000 }, ...over });
  const few = scorecard(Array.from({ length: 12 }, (_, i) => rec(i)), { now: NOW });
  assert.equal(few.ready.A.ready, false);
  assert.match(few.ready.A.missing[0], /12 of 20 houses/);
  const enough = scorecard(Array.from({ length: 22 }, (_, i) => rec(i)), { now: NOW });
  assert.equal(enough.byGrade.A.withMatt, 22);
  assert.equal(enough.ready.A.ready, true, JSON.stringify(enough.ready.A.missing));
  assert.match(scorecardLine(enough), /grade A is ready for your switch/);
});

test("rehab under Matt's on more than 30% of houses holds a grade back", () => {
  const low = (i) => ({ v2: { arv: 600000, rehab: 60000, walkAway: 300000, grade: "A", at: day(1) }, outcome: { mattArv: 600000, mattRehab: 90000 } });
  const card = scorecard(Array.from({ length: 25 }, (_, i) => low(i)), { now: NOW });
  assert.equal(card.byGrade.A.rehabBelowShare, 1);
  assert.ok(card.ready.A.missing.some((x) => /rehab under yours on 100%/.test(x)));
  assert.deepEqual(BARS, { minHouses: 20, arvGap: 0.05, rehabBelowShare: 0.3, overMatt: 0.1 });
});

test("the card splits by lead source and keeps the last 30 days apart from the 30 before", () => {
  const r = (lead, ago, gap) => ({ v2: { arv: 600000 * (1 + gap), rehab: 90000, walkAway: 300000, grade: "B", at: day(ago) }, leadSource: lead, outcome: { mattArv: 600000, mattRehab: 90000 } });
  const card = scorecard([r("agent_brought", 5, 0.02), r("hook", 10, 0.04), r("agent_brought", 40, 0.12)], { now: NOW });
  assert.deepEqual(Object.keys(card.byLead).sort(), ["agent_brought", "hook"]);
  assert.equal(card.trend.last30.n, 2);
  assert.equal(card.trend.prior30.n, 1);
  assert.ok(card.trend.last30.arvGap < card.trend.prior30.arvGap, "getting closer");
  assert.equal(graduated(card.byGrade.C).ready, false);
});

/* ---------- against their number, and an honest median (2026-11-09) ---------- */

// Twenty-two houses that clear every bar against Matt's own numbers.
const ready = (i, over = {}) => ({ v2: { arv: 600000, rehab: 95000, walkAway: 310000, grade: "A", at: day(1 + (i % 20)) }, outcome: { mattArv: 610000, mattRehab: 90000 }, ...over });

test("a walk-away above the seller's stated number counts against the grade", () => {
  const over = ready(0, { reads: { sellerNumber: 300000 } });
  const m = measure(over);
  assert.equal(m.overTheir, true);
  assert.equal(Math.round(m.walkVsTheir * 1000) / 1000, 1.033);
  // Their number said later (property_details), not known when the engine priced it.
  assert.equal(measure(ready(1, { outcome: { mattArv: 610000, mattRehab: 90000, theirNumber: 330000 } })).overTheir, false);
  const card = scorecard([over, ...Array.from({ length: 21 }, (_, i) => ready(i + 1))], { now: NOW });
  assert.equal(card.byGrade.A.overTheir, 1);
  assert.equal(card.byGrade.A.withTheir, 1);
  assert.equal(card.ready.A.ready, false);
  assert.ok(card.ready.A.missing.some((x) => /1 walk-away above their stated number/.test(x)), card.ready.A.missing.join("; "));
});

test("ARV gaps of 2, 4, 10 and 12 percent read 7 percent and not ready", () => {
  const gaps = [0.02, 0.04, 0.10, 0.12];
  const recs = Array.from({ length: 20 }, (_, i) => ready(i, { v2: { arv: 600000 * (1 + gaps[i % 4]), rehab: 95000, walkAway: 310000, grade: "A", at: day(1 + i) }, outcome: { mattArv: 600000, mattRehab: 90000 } }));
  const card = scorecard(recs, { now: NOW });
  assert.equal(card.byGrade.A.arvGap, 0.07);
  assert.equal(card.ready.A.ready, false);
  assert.ok(card.ready.A.missing.some((x) => /ARV off yours by 7%/.test(x)), card.ready.A.missing.join("; "));
});

test("the engine's ARV and rehab are measured against the agent's own read", () => {
  const m = measure({ v2: { arv: 660000, rehab: 60000, walkAway: 300000, grade: "B", at: day(2) }, reads: { theirRepairs: 80000 }, outcome: { theirArv: 600000 } });
  assert.equal(m.arvVsTheir, 1.1);
  assert.equal(m.rehabVsTheir, 0.75);
  const card = scorecard([{ v2: { arv: 660000, rehab: 60000, walkAway: 300000, grade: "B", at: day(2) }, reads: { theirRepairs: 80000 }, outcome: { theirArv: 600000 } }], { now: NOW });
  assert.equal(card.byGrade.B.arvVsTheir, 1.1);
  assert.equal(card.byGrade.B.rehabVsTheir, 0.75);
});

test("their read on a house is the newest number they said about that house", async () => {
  const { theirReadOf } = await import("./price-scorecard.js");
  const events = [
    { type: "property_details", address: "12 Alder Way, Kent, WA", at: day(9), data: { sellerAsk: 410000 } },
    { type: "property_details", address: "12 Alder Way, Kent WA", at: day(3), data: { sellerAsk: 395000 } },
    { type: "agent_estimate", address: "12 Alder Way, Kent, WA", at: day(4), data: { arv: 520000, rehab: 70000 } },
    { type: "property_details", address: "99 Other Rd, Kent, WA", at: day(1), data: { sellerAsk: 1 } },
  ];
  assert.deepEqual(theirReadOf({ address: "12 Alder Way, Kent, WA 98030", events }), { theirNumber: 395000, theirArv: 520000, theirRehab: 70000 });
});

test("the deals and the buyers' answer key are a second bar", async () => {
  const { goldenBar } = await import("./price-scorecard.js");
  // An invented golden set: one win, one that died, one still open.
  const golden = { deals: [
    { id: "w1", outcome: "won", contract: 290000, matt: { arv: 520000, rehab: 50000 }, buyers: {} },
    { id: "d1", outcome: "dead", contract: 400000, matt: { arv: 600000, rehab: 40000 }, buyers: { arv: 540000, rehab: 120000 } },
    { id: "o1", outcome: "open", contract: 350000, matt: { arv: 500000, rehab: 40000 }, buyers: {} },
  ] };
  const price = ({ arv, rehab }) => ({ walkAway: 0.7 * arv - rehab - 15000 });
  const bar = goldenBar(golden, { price });
  assert.deepEqual(bar.won, { n: 1, reached: 1 });
  assert.deepEqual(bar.dead, { n: 1, stayedOut: 1 }, "on the buyers' numbers the walk-away sits 10% or more under a deal that died");
  assert.equal(bar.rows.length, 2, "an open deal isn't scored");
});

// Grade B (Matt, 2026-11-10) runs a week in the shadow before it goes live: the card counts the
// numbers it would have sent, tells a B send from an A send, and sets the lower open beside Matt's.
test("the scorecard tells a grade-B send from a grade-A one and counts the numbers it would have sent", () => {
  const sentB = { id: "b", address: "12 Alder Ct, Kent, WA 98030", status: "sent", cashAmount: 252000, sends: [{ ts: day(3) }], autoUnderwrite: { basis: "engine", grade: "B" },
    pricing: { live: true, grade: "B", open: 252000, engineOpen: 280000, walkAway: 295000 }, createdAt: day(4), updatedAt: day(3) };
  assert.equal(outcomeOf({ address: sentB.address, offers: [sentB] }).machineGrade, "B");
  const sentA = { ...sentB, id: "a", pricing: { ...sentB.pricing, grade: "A", open: 280000 }, cashAmount: 280000 };
  assert.equal(outcomeOf({ address: sentA.address, offers: [sentA] }).machineGrade, "A");
  assert.equal(outcomeOf({ address: sentA.address, offers: [{ ...sentA, pricing: undefined }] }).machineGrade, null, "an old machine send has no grade");

  const rec = (gradeB, outcome = {}) => ({ v2: { grade: "B", arv: 500000, rehab: 80000, walkAway: 255000, open: 240000, at: day(2), gradeB }, outcome });
  const records = [
    rec({ mode: "shadow", open: 216000, wouldSend: true }, { mattNumber: 240000 }),
    rec({ mode: "shadow", open: 216000, wouldSend: false, held: "no fit" }),
    rec({ mode: "live", open: 216000, sent: true }, { machineSent: 216000, machineGrade: "B" }),
    rec(undefined),
  ];
  const card = scorecard(records, { now: NOW });
  assert.deepEqual(card.byGrade.B.gradeB, { priced: 3, wouldSend: 1, sent: 1, withMatt: 1, openVsMatt: 0.9 });
  assert.deepEqual(card.byGrade.B.sentByGrade, { A: 0, B: 1 });
  assert.match(scorecardLine(card), /Grade B at the lower open: 3 priced, 1 would have gone out in the shadow, 1 went; it opened at 90% of yours \(1\)\./);
  assert.doesNotMatch(scorecardLine(scorecard([rec(undefined)], { now: NOW })), /Grade B at the lower open/, "nothing said with grade B off");
});

/* ---------- audit 2026-12-10 (U1, L2): the card graded the engine against itself ---------- */

// An engine draft Matt published: the row's inputs are the engine's, stamped approved by "publish".
const published = (over = {}) => ({
  id: "p1", address: "77 Spruce Way, Kent, WA 98030", status: "sent", cashAmount: 405000, sends: [{ ts: day(3) }],
  approved: { by: "publish", at: day(3) }, autoUnderwrite: { leadSource: "hook" },
  calc: { inputs: { arv: 810000, repairs: 132000 } },
  snapshot: { engine: { grade: "A", arv: 810000, rehab: 132000, open: 405000, walkAway: 420000 } },
  createdAt: day(4), updatedAt: day(3), ...over,
});
const engineRec = (outcome) => ({ v2: { arv: 810000, rehab: 132000, walkAway: 420000, open: 405000, grade: "A", at: day(3) }, outcome });

test("an engine draft Matt published without changing it is not counted as his own number", () => {
  const o = outcomeOf({ address: published().address, offers: [published()] });
  assert.deepEqual(o.mattOwn, { arv: false, rehab: false, number: false });
  assert.equal(o.engineKept, true);
  const m = measure(engineRec(o));
  assert.equal(m.arvGap, null, "the engine's ARV against itself is no gap");
  assert.equal(m.rehabBelow, null);
  assert.equal(m.walkVsMatt, null);
  const card = scorecard([engineRec(o)], { now: NOW });
  assert.equal(card.total.withMatt, 0, "not a house with his own price");
  assert.equal(card.total.engineKept, 1, "counted on its own line instead");
  assert.match(scorecardLine(card), /0 with your own number, 1 kept at the engine's own figures/);
});

test("a published engine draft where Matt changed only the rehab counts his rehab and not the engine's ARV", () => {
  const offer = published({ calc: { inputs: { arv: 810000, repairs: 160000 } }, cashAmount: 380000 });
  const o = outcomeOf({ address: offer.address, offers: [offer] });
  assert.deepEqual(o.mattOwn, { arv: false, rehab: true, number: true });
  assert.equal(o.engineKept, false);
  const m = measure(engineRec(o));
  assert.equal(m.arvGap, null);
  assert.equal(m.rehabBelow, true, "the engine's 132k is under his 160k");
  assert.ok(m.walkVsMatt != null, "his rehab moves the walk-away at the same formula");
  assert.equal(scorecard([engineRec(o)], { now: NOW }).total.withMatt, 1);
  // A row with no engine read on it (a skeleton or Bricked draft) is all his, as before.
  const hand = published({ snapshot: {} });
  assert.deepEqual(outcomeOf({ address: hand.address, offers: [hand] }).mattOwn, { arv: true, rehab: true, number: true });
});

test("a machine number that never went out is not counted as a machine send", () => {
  const passed = { id: "m1", address: "8 Larch St, Kent, WA 98030", status: "we_passed", cashAmount: 250000, autoUnderwrite: { basis: "engine", grade: "A" },
    pricing: { live: true, grade: "A", open: 250000, walkAway: 265000 }, statusHistory: [{ status: "we_passed", ts: day(2) }], createdAt: day(3), updatedAt: day(2) };
  const o = outcomeOf({ address: passed.address, offers: [passed] });
  assert.equal(o.machineSent, null);
  assert.equal(o.machineGrade, null);
  assert.equal(o.sent, false);
  const went = { ...passed, id: "m2", status: "passed", sends: [{ ts: day(2) }] };
  assert.equal(outcomeOf({ address: went.address, offers: [went] }).machineSent, 250000);
});

test("the readiness report says how often our sent numbers were agreed and where the walk-away sits against their number", () => {
  const rec = (i) => ready(i, { reads: { sellerNumber: 470000 }, outcome: { mattArv: 610000, mattRehab: 90000, sent: i < 10, agreed: i === 0 } });
  const card = scorecard(Array.from({ length: 22 }, (_, i) => rec(i)), { now: NOW });
  const under = card.ready.A.underPricing;
  assert.deepEqual([under.sent, under.agreed, under.withTheir], [10, 1, 22]);
  assert.equal(under.walkVsTheir, 0.66);
  assert.match(under.line, /1 of 10 houses whose number went out agreed; the walk-away sits at 66% of their number at the median \(22 houses\)/);
  assert.equal(card.ready.A.ready, true, "a read, not a bar: it holds nothing back");
  assert.ok(!card.ready.A.missing.some((x) => /agreed/.test(x)));
  assert.match(scorecardLine(card), /1 of 10 houses whose number went out agreed/);
});

// Review of PR #42: a draft at the engine's ARV and rehab where Matt raised only the number fell
// out of every count: not his own figures, and not kept at the engine's either.
test("a published engine draft where Matt changed only the number shows on the card", () => {
  const offer = published({ cashAmount: 458000 });
  const o = outcomeOf({ address: offer.address, offers: [offer] });
  assert.deepEqual(o.mattOwn, { arv: false, rehab: false, number: true });
  const card = scorecard([engineRec(o)], { now: NOW });
  assert.equal(card.total.withMatt, 0, "his ARV and rehab are the engine's: nothing to measure them by");
  assert.equal(card.total.engineKept, 0);
  assert.deepEqual(card.total.numberOnly, { n: 1, vsOpen: 1.131, vsWalk: 1.09, overWalk: 1 });
  assert.match(scorecardLine(card), /1 where you changed only the number \(yours 113% of the engine's open and 109% of its walk-away at the median; 1 over its walk-away\)/);
});

test("switching the live ARV rate does not reprice historical comparisons",()=>{
  const outcome={mattArv:500000,mattRehab:85000};
  const old={v2:{at:day(8),arv:500000,rehab:85000,investorPrice:265000,walkAway:250000},outcome};
  const current={v2:{at:day(1),walkAway:275000,policy:{maoPct:75,minFee:15000}},outcome};
  assert.equal(measure(old,{maoPct:75}).walkVsMatt,1);
  assert.equal(measure(current,{maoPct:70}).walkVsMatt,1);
  const {byRate}=scorecard([old,current],{now:NOW});
  assert.equal(byRate["70%"].n,1);
  assert.equal(byRate["75%"].n,1);
});
