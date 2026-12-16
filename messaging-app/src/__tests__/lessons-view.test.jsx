import { test, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { buildPostMortem, dealScorecard, lessons } from "@shared/post-mortem.js";
import { LessonsBody, EngineScorecard, LostBy } from "../LessonsView.jsx";
import { lostBy } from "@shared/lost-by.js";
import { scorecard } from "@shared/price-scorecard.js";
import { PostMortemBody } from "../PostMortemView.jsx";

const snap = { underwriteMode: "lowball", maoPctOfArv: 70, wholesaleFee: 30000, cashPctOfArv: 90, repairBuffer: 30000, repairHeavyPctOfArv: 10, repairBaseMult: 2, repairHeavyMult: 1.5, precisionJitter: true };
const bellevue = {
  id: "o1", address: "10836 Northeast 12th Place, Bellevue, Washington 98004", contactId: "a1", contactName: "David L", createdAt: "2026-08-11T01:30:00Z", cashAmount: 1934755,
  calc: { inputs: { askingPrice: 0, arv: 2450000, repairs: 120000 }, settings: snap, offers: { cash: { mode: "lowball", amount: 1934755 } } },
  deal: { stage: "fell_through", createdAt: "2026-08-11T01:40:00Z", contractPrice: 1850000, assignmentFee: 45000, fellThroughReason: "Price too high", fellThroughCode: "buyers_passed_price",
    stageHistory: [{ stage: "under_contract", ts: "2026-08-11T01:40:00Z" }, { stage: "fell_through", ts: "2026-08-18T18:00:00Z" }],
    investors: [{ contactId: "b1", name: "Pat M", status: "passed", reason: { code: "price", note: "ARV is 1.7-1.9M", at: "2026-08-12T00:00:00Z" } }, { contactId: "b2", name: "Rith R", status: "sent" }], feedback: [] },
};
const vashon = {
  id: "o2", address: "21904 Vashon Hwy SW, Vashon, WA 98070", contactId: "a2", createdAt: "2026-08-03T19:00:00Z", cashAmount: 371030,
  calc: { inputs: { askingPrice: 0, arv: 900000, repairs: 250000 }, settings: { ...snap, wholesaleFee: 16000 }, offers: { cash: { mode: "lowball", amount: 371030 } } },
  deal: { stage: "closed", createdAt: "2026-08-09T18:00:00Z", contractPrice: 371030, assignmentFee: 15000, stageHistory: [{ stage: "under_contract", ts: "2026-08-09T18:00:00Z" }, { stage: "closed", ts: "2026-08-31T18:00:00Z" }], investors: [] },
};
const settings = { underwriteMode: "lowball", maoPctOfArv: 72.5, wholesaleFee: 30000 };

test("the post-mortem page shows the gap, the seller's number, the buyer's words and the reading", () => {
  const pm = buildPostMortem({ offer: bellevue, settings, agentThread: "[2026-08-11 00:35] THEM sms: $1.85 is my breakeven\n", analysis: {
    rootCauses: [{ code: "buyers_passed_price", weight: 0.9, summary: "We wrote the seller's break-even.", evidence: [{ who: "agent", quote: "$1.85 is my breakeven", at: "2026-08-11" }] }],
    agentSide: { narrative: "He named 1.85M and we agreed.", concessions: [], backOutResponse: "Gracious." },
    buyerSide: { narrative: "Nobody could make 1.9M work.", whatTheyNeeded: "Closer to 1.4M." },
    whatWouldHaveSold: { price: 1595000, basis: "70% rule" }, lessons: ["Run the line before answering a named price."], offerProcessChanges: ["Check the ceiling at promote."], by: "session",
  } });
  const html = renderToStaticMarkup(<PostMortemBody pm={pm} />);
  expect(html).toContain("$1,895,000");
  expect(html).toContain("$1,595,000");
  expect(html).toContain("$300,000");
  expect(html).toContain("seller&#x27;s own number");
  expect(html).toContain("ARV is 1.7-1.9M");
  expect(html).toContain("Buyers passed on price");
  expect(html).toContain("Run the line before answering a named price.");
  expect(html).toContain("Most a flipper would pay");
  expect(html).toContain("Why it died");
  // A deal that sold has nothing to explain away.
  expect(renderToStaticMarkup(<PostMortemBody pm={pm} sold />)).toContain("How it went");
});

test("the lessons block renders the recommendations with their evidence and an Apply button per settings delta", () => {
  const data = { ...lessons({ postMortems: [buildPostMortem({ offer: bellevue, settings })], controls: [dealScorecard({ offer: vashon, settings })], settings }), digestSaved: "" };
  const html = renderToStaticMarkup(<LessonsBody data={data} />);
  expect(html).toContain("Contract price + fee must sit at or under 72.5% of ARV minus repairs");
  expect(html).toContain("Apply");
  expect(html).toContain("Underwrite mode → mao");
  expect(html).toContain("10836 Northeast 12th Place: buyers were asked $1,895,000");
  expect(html).toContain("Save digest");
  expect(data.digest).not.toMatch(/\$/);
});

// 2026-10-15: Matt's own revisions calibrate the underwriter (shared/calibration.js).
test("the lessons block shows a calibration from his revisions with its Apply, and a note when there isn't enough yet", async () => {
  const { calibrationReport } = await import("@shared/calibration.js");
  const offers = [4, 5, 6, 7, 8].map((pct, i) => ({ id: `o${i}`, address: `${100 + i} Fern Way, Kent, WA 98030`, cashAmount: 300000, autoUnderwrite: { passed: true },
    revisions: [{ ts: "2026-10-15T18:00:00Z", from: 320000, to: 300000, by: "you", arv: [500000, 500000 * (1 - pct / 100)], repairs: [50000, 50000], sqft: 1400, yearBuilt: 1962 }] }));
  const calib = calibrationReport({ offers });
  const base = lessons({ postMortems: [], controls: [], settings });
  const data = { ...base, recommendations: calib.recommendations, current: { ...base.current, underwriteCalibration: null }, calibration: { note: calib.note }, digestSaved: "", autoPricing: true };
  const html = renderToStaticMarkup(<LessonsBody data={data} />);
  expect(html).toContain("Our ARV runs high against your revisions — take 6% off it");
  expect(html).toContain("Calibration from your revisions → ARV −6%");
  expect(html).toContain("Now: Calibration from your revisions off");
  const thin = calibrationReport({ offers: offers.slice(0, 2) });
  const note = renderToStaticMarkup(<LessonsBody data={{ ...base, recommendations: [], calibration: { note: thin.note }, digestSaved: "", autoPricing: true }} />);
  expect(note).toContain("Not enough of your revisions yet to calibrate: 2 of 5");
  // Off, it would tune a pricer that isn't running, so there's no card and no button.
  const manual = renderToStaticMarkup(<LessonsBody data={{ ...data, autoPricing: false }} />);
  expect(manual).not.toContain("Our ARV runs high");
  expect(manual).not.toContain("Apply");
  expect(manual).toContain("Nothing to suggest yet.");
});

test("the offer engine's scorecard says it has nothing yet, or how close it is to your numbers and whether grade A is ready", () => {
  const off = renderToStaticMarkup(<EngineScorecard data={{ switches: { shadow: false }, records: 0, card: scorecard([]) }} />);
  expect(off).toContain("Nothing measured yet");
  const now = Date.parse("2026-11-20T03:00:00Z");
  const recs = Array.from({ length: 22 }, (_, i) => ({ v2: { arv: 600000, rehab: 95000, walkAway: 310000, grade: "A", at: new Date(now - i * 86400000).toISOString() }, outcome: { mattArv: 610000, mattRehab: 90000 } }));
  const on = renderToStaticMarkup(<EngineScorecard data={{ switches: { shadow: true }, records: 22, card: scorecard(recs, { now }) }} />);
  expect(on).toContain("22 houses priced");
  expect(on).toContain("Grade A has cleared the bars");
});

test("the engine's scorecard counts walk-aways over the seller's number, reads the evening's card, and works it out now on a press", () => {
  const now = Date.parse("2026-11-20T03:00:00Z");
  const recs = Array.from({ length: 22 }, (_, i) => ({ v2: { arv: 600000, rehab: 95000, walkAway: 310000, grade: "A", at: new Date(now - i * 86400000).toISOString() },
    outcome: { mattArv: 610000, mattRehab: 90000 }, ...(i === 0 ? { reads: { sellerNumber: 300000 } } : {}) }));
  const html = renderToStaticMarkup(<EngineScorecard data={{ switches: { shadow: true }, records: 22, stored: true, at: "2026-11-20T03:30:00Z", card: scorecard(recs, { now }) }} onFresh={() => {}} />);
  expect(html).toContain("Over their number");
  expect(html).toContain("1 of 1");
  expect(html).toContain("1 walk-away above their stated number");
  expect(html).toContain("From the evening run");
  expect(html).toContain("Work it out now");
});

// Grade B's week in the shadow (2026-11-10): what it would have sent, beside Matt's own numbers.
test("the engine's scorecard says how many grade-B numbers would have gone out and where they opened against yours", () => {
  const now = Date.parse("2026-11-20T03:00:00Z");
  const b = (i, gradeB, outcome = {}) => ({ v2: { arv: 500000, rehab: 80000, walkAway: 255000, open: 240000, grade: "B", at: new Date(now - i * 86400000).toISOString(), gradeB }, outcome });
  const recs = [b(1, { mode: "shadow", open: 216000, wouldSend: true }, { mattNumber: 240000 }), b(2, { mode: "shadow", open: 216000, wouldSend: false })];
  const html = renderToStaticMarkup(<EngineScorecard data={{ switches: { shadow: true, liveB: "shadow" }, records: 2, card: scorecard(recs, { now }) }} />);
  expect(html).toContain("Grade B at the lower open: 2 priced, 1 would have gone out, 0 went, opening at 90% of your number (1 with yours).");
  const none = renderToStaticMarkup(<EngineScorecard data={{ switches: { shadow: true }, records: 1, card: scorecard([b(1, undefined)], { now }) }} />);
  expect(none).not.toContain("Grade B at the lower open");
});

// 2026-12-05: the houses we lost, against what they sold for or the agent's own number (shared/lost-by.js).
test("Results shows the houses we lost, how close we were, and links each offer", () => {
  const out = (id, over) => ({ id, cashAmount: 300000, status: "passed", createdAt: "2026-09-01T18:00:00Z", sends: [{ ts: "2026-09-02T18:00:00Z" }],
    statusHistory: [{ status: "sent", ts: "2026-09-02T18:00:00Z" }, { status: "passed", ts: "2026-09-10T18:00:00Z" }], ...over });
  const report = lostBy([
    out("lost0001", { soldAfter: { price: 318000, at: "2026-10-20" } }),
    out("lost0002", { cashAmount: 280000, engineWalkAway: 300000, autoUnderwrite: { basis: "engine", grade: "A" },
      statusNote: "Their number ($390,000) is more than 10% over the most we'd pay ($300,000) — filed as a pass." }),
  ]);
  const html = renderToStaticMarkup(<LostBy data={report} autoPricing />);
  expect(html).toContain("2 houses · 0 lost by 5% or less (0%) · 1 by 10% or less (50%) · median gap +18%");
  expect(html).toContain("Sep 2026 2 · 50% lost by 10% or less · median +18%");
  expect(html).toContain("By engine grade: A 1 · 0% lost by 10% or less · median +30%");
  expect(html).toContain("Our number is the most we would have paid.");
  expect(html).toContain("offer_id=lost0001");
  expect(html).toContain("$318,000");
  expect(html).toContain("+6%");
  expect(html).toContain("Sold for");
  expect(html).toContain("Their number, from the pass note");
  expect(html).not.toContain(">lost0001<");
  // Nothing about the engine while a person prices every house.
  const manual = renderToStaticMarkup(<LostBy data={report} />);
  expect(manual).toContain("2 houses");
  expect(manual).not.toMatch(/engine|Automatic price/);
  // A sale far under ours is no close miss: in neither band, counted as gone at or under ours.
  const under = renderToStaticMarkup(<LostBy data={lostBy([out("lost0003", { soldAfter: { price: 225000, at: "2026-10-20" } })])} />);
  expect(under).toContain("1 house · 0 lost by 5% or less (0%) · 0 by 10% or less (0%) · median gap −25% · 1 went at or under our number");
  const none = renderToStaticMarkup(<LostBy data={lostBy([])} />);
  expect(none).toContain("No house we lost has a sale or a number of theirs on record yet.");
});

// Audit 2026-12-10 (ARC-02, L9): with the offer engine pricing, Lessons read the old calculator's dials.
test("in engine mode the lessons say the engine's line and mark the old dials as hand pricing only", () => {
  const engine = { ...settings, maoPctOfArv: 75, autoUnderwriteMode: "engine", pricingV2: { maoPct: 70, targetFee: 30000, minFee: 15000 } };
  const data = { ...lessons({ postMortems: [buildPostMortem({ offer: bellevue, settings: engine })], controls: [dealScorecard({ offer: vashon, settings: engine })], settings: engine }), digestSaved: "", autoPricing: true };
  const html = renderToStaticMarkup(<LessonsBody data={data} />);
  expect(html).toContain("the engine prices at 70%");
  expect(html).toContain("Contract price + fee must sit at or under the engine&#x27;s 70% of ARV minus repairs");
  expect(html).toContain("Hand pricing only");
  expect(html).toContain("the offer engine prices at 70% of ARV less rehab, opens with a $30,000 fee and walks away at $15,000");
  expect(data.digest).not.toContain("75%");
  // The old calculator's mode: no engine line, and the dial is every offer's.
  const old = renderToStaticMarkup(<LessonsBody data={{ ...lessons({ postMortems: [buildPostMortem({ offer: bellevue, settings })], controls: [], settings }), digestSaved: "", autoPricing: true }} />);
  expect(old).not.toContain("the engine prices at");
  expect(old).toContain("Every offer");
});

// Audit 2026-12-10 (U1, L2): the card counted engine drafts published unchanged as Matt's own numbers.
test("the engine's scorecard counts drafts kept at the engine's own figures apart from yours and reads under-pricing per grade", () => {
  const now = Date.parse("2026-11-20T03:00:00Z");
  const at = new Date(now - 86400000).toISOString();
  const kept = { v2: { arv: 600000, rehab: 90000, walkAway: 300000, grade: "A", at }, reads: { sellerNumber: 450000 },
    outcome: { mattArv: 600000, mattRehab: 90000, mattNumber: 285000, mattOwn: { arv: false, rehab: false, number: false }, engineKept: true, sent: true, agreed: false } };
  const html = renderToStaticMarkup(<EngineScorecard data={{ switches: { shadow: true }, records: 1, card: scorecard([kept], { now }) }} />);
  expect(html).toContain("0 with your own number");
  expect(html).toContain("1 kept at the engine&#x27;s own figures");
  expect(html).toContain("Under-pricing, grade A (a read, not a bar): 0 of 1 house whose number went out agreed; the walk-away sits at 67% of their number at the median (1 house).");
});

// Review of PR #42: a draft at the engine's ARV and rehab with only the number raised showed nowhere.
test("the engine's scorecard shows the houses where you changed only the number against its open", () => {
  const now = Date.parse("2026-11-20T03:00:00Z");
  const at = new Date(now - 86400000).toISOString();
  const raised = { v2: { arv: 600000, rehab: 90000, open: 300000, walkAway: 320000, grade: "A", at },
    outcome: { mattArv: 600000, mattRehab: 90000, mattNumber: 336000, mattOwn: { arv: false, rehab: false, number: true }, sent: true } };
  const html = renderToStaticMarkup(<EngineScorecard data={{ switches: { shadow: true }, records: 1, card: scorecard([raised], { now }) }} />);
  expect(html).toContain("1 where you changed only the number");
  expect(html).toContain("Where you changed only the number (1), yours sat at 112% of the engine&#x27;s open at the median, over its walk-away on 1.");
  expect(html).not.toContain("Its numbers are never sent");
});

// Audit 2026-12-10 (L4, L6): the engine era, and a counter at or under our offer.
test("the houses we lost show the engine's walk-away beside theirs, the houses it priced that never went out, and the counters set aside", async () => {
  const out = (id, over) => ({ id, cashAmount: 300000, status: "passed", createdAt: "2026-11-20T18:00:00Z", sends: [{ ts: "2026-11-21T18:00:00Z" }],
    statusHistory: [{ status: "sent", ts: "2026-11-21T18:00:00Z" }, { status: "passed", ts: "2026-11-25T18:00:00Z" }], ...over });
  const note = "Their number ($345,000) is more than 10% over the most we'd pay ($300,000) — filed as a pass.";
  const report = lostBy([
    out("lost0004", { address: "12 Fir Ln, Kent, WA 98030", soldAfter: { price: 330000, at: "2026-12-05" } }),
    out("lost0005", { counter: { amount: 290000, at: "2026-11-23T18:00:00Z" } }),
    { id: "lost0006", address: "9 Ash Pl, Kent, WA 98030", cashAmount: 290000, status: "we_passed", statusNote: note, statusAt: "2026-11-22T18:00:00Z", statusHistory: [{ status: "we_passed", ts: "2026-11-22T18:00:00Z" }] },
  ], { engineByHouse: new Map([["12firln", { grade: "B", walkAway: 310000 }], ["9ashpl", { grade: "A", walkAway: 300000 }]]) });
  const html = renderToStaticMarkup(<LostBy data={report} autoPricing />);
  expect(html).toContain("The engine priced 1 of these: 1 lost by 10% or less of its walk-away (100%), median gap +6.5%.");
  expect(html).toContain("It also priced 1 house whose number never went out and the house was lost or passed: theirs +15% against its walk-away at the median (0 within 10%).");
  expect(html).toContain("1 house left out: the only number of theirs was a counter at or under our offer");
  expect(html).toContain("B $310,000");
});
