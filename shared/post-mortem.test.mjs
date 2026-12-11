// post-mortem.test.mjs — the arithmetic of a dead deal, pinned to the five
// real ones that taught it: three that fell through (Bellevue, Edmonds,
// Seattle NE 54th) and two that sold (Vashon, Snohomish). Run with:
//   node --test shared/post-mortem.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import {
  FELL_THROUGH_CODES, normalizeFellThroughCode, codeFromPassReasons, buyerCeiling, dealScorecard,
  buildPostMortem, lessons, normalizeAnalysis, amountsIn,
} from "./post-mortem.js";

const snap = (over = {}) => ({ underwriteMode: "lowball", maoPctOfArv: 70, wholesaleFee: 30000, cashPctOfArv: 90, repairBuffer: 30000, repairHeavyPctOfArv: 10, repairBaseMult: 2, repairHeavyMult: 1.5, precisionJitter: true, ...over });
const inv = (name, status, reason = null) => ({ contactId: `c-${name.toLowerCase().replace(/\s+/g, "-")}`, name, status, reason, addedAt: "2026-08-11T02:00:00Z", updatedAt: "2026-08-12T02:00:00Z" });

const bellevue = {
  id: "o-bellevue", address: "10836 Northeast 12th Place, Bellevue, Washington 98004", contactId: "agent-leonti", contactName: "David Leonti",
  createdAt: "2026-08-11T01:30:00Z", cashAmount: 1934755.04,
  calc: { inputs: { askingPrice: 0, arv: 2450000, repairs: 120000 }, settings: snap(), offers: { cash: { mode: "lowball", amount: 1934755.04 } } },
  deal: { stage: "fell_through", createdAt: "2026-08-11T01:40:00Z", contractPrice: 1850000, assignmentFee: 45000, fellThroughReason: "Price too high",
    stageHistory: [{ stage: "under_contract", ts: "2026-08-11T01:40:00Z" }, { stage: "fell_through", ts: "2026-08-18T18:00:00Z" }],
    investors: [inv("Vlad T", "passed"), inv("Rith R", "sent"), inv("Kate B", "passed"), inv("Sam S", "passed"), inv("Jon T", "sent")], feedback: [] },
};
const edmonds = {
  id: "o-edmonds", address: "22018 76th Avenue West, Edmonds, Washington 98026", contactId: "agent-shaw", contactName: "Catrina Shaw",
  createdAt: "2026-08-28T20:00:00Z", cashAmount: 485721,
  revisions: [{ ts: "2026-09-04T16:13:30Z", from: 465568, to: 460990 }, { ts: "2026-09-04T17:00:50Z", from: 460990, to: 470990 }, { ts: "2026-09-06T19:30:00Z", from: 470990, to: 481964 }, { ts: "2026-09-06T19:31:14Z", from: 481964, to: 485721 }],
  calc: { inputs: { askingPrice: 0, arv: 700000, repairs: 30000 }, settings: snap({ underwriteMode: "backstack", wholesaleFee: 9000 }), offers: { cash: { mode: "backstack", amount: 485721 } } },
  deal: { stage: "fell_through", createdAt: "2026-09-04T18:00:00Z", contractPrice: 480000, assignmentFee: 9000, fellThroughReason: "price, not accurate rehab estimate",
    stageHistory: [{ stage: "under_contract", ts: "2026-09-04T18:00:00Z" }, { stage: "fell_through", ts: "2026-09-10T18:00:00Z" }],
    investors: [
      inv("Flavia G", "passed", { code: "rehab_scope", note: "30k rehab 🤣", at: "2026-09-09T00:13:00Z" }),
      inv("Alex C", "passed", { code: "rehab_scope", note: "needs way over $30k", at: "2026-09-09T00:21:00Z" }),
      inv("Richard R", "passed", { code: "price", note: "aggressive on the resale price", at: "2026-09-09T00:42:00Z" }),
      inv("Phong M", "passed", { code: "area", note: "Not this one", at: "2026-09-08T15:26:00Z" }),
      inv("Denis V", "passed", { code: "area", note: "busy rd", at: "2026-09-09T20:59:00Z" }),
      inv("Isaiah A", "sent"),
    ],
    feedback: [{ contactId: "c-denis-v", code: "condition", note: "Busy rd", ts: "2026-09-09T20:59:00Z" }] },
};
const seattle = {
  id: "o-seattle", address: "2010 Northeast 54th Street, Seattle, Washington 98105", contactId: "agent-stevens", contactName: "Georgia Stevens",
  createdAt: "2026-08-05T19:00:00Z", cashAmount: 833120.69,
  calc: { inputs: { askingPrice: 0, arv: 1200000, repairs: 110000 }, settings: snap(), offers: { cash: { mode: "lowball", amount: 833120.69 } } },
  deal: { stage: "fell_through", createdAt: "2026-08-09T18:00:00Z", contractPrice: 833120.69, assignmentFee: 10000, fellThroughReason: "Price to High given rehab",
    stageHistory: [{ stage: "under_contract", ts: "2026-08-09T18:00:00Z" }, { stage: "fell_through", ts: "2026-08-17T18:00:00Z" }],
    investors: [inv("Regina W", "passed"), inv("Greg E", "sent"), inv("Deepali P", "passed"), inv("Lisa K", "sent"), inv("Sid B", "sent"), inv("Taj S", "passed"), inv("Dave B", "sent"), inv("Varun J", "sent"), inv("Chan L", "passed"), inv("Shane M", "sent"), inv("Glenn F", "sent"), inv("Emory T", "sent")], feedback: [] },
};
const vashon = {
  id: "o-vashon", address: "21904 Vashon Hwy SW, Vashon, WA 98070", contactId: "agent-ponio", contactName: "Allan Ponio",
  createdAt: "2026-08-03T19:00:00Z", cashAmount: 371030.22,
  calc: { inputs: { askingPrice: 0, arv: 900000, repairs: 250000 }, settings: snap({ wholesaleFee: 16000 }), offers: { cash: { mode: "lowball", amount: 371030.22 } } },
  deal: { stage: "closed", createdAt: "2026-08-09T18:00:00Z", contractPrice: 371030.22, assignmentFee: 15000,
    stageHistory: [{ stage: "under_contract", ts: "2026-08-09T18:00:00Z" }, { stage: "buyer_found", ts: "2026-08-10T18:00:00Z" }, { stage: "closed", ts: "2026-08-31T18:00:00Z" }],
    investors: [inv("Todd G", "sent"), inv("Robert H", "committed"), inv("Manuel M", "sent")], feedback: [],
    // Since 2026-11-09 a sold deal counts in the lessons only on a price somebody recorded.
    outcome: { price: 386030, closedAt: "2026-08-31" } },
};
const snohomish = {
  id: "o-snohomish", address: "1415 2nd St, Snohomish, WA 98290", contactId: "agent-simonson", contactName: "Christian Simonson",
  createdAt: "2026-08-28T20:00:00Z", cashAmount: 420000,
  calc: { inputs: { askingPrice: 0, arv: 750000, repairs: 90000 }, settings: snap({ maoPctOfArv: 72.5 }), offers: { cash: { mode: "lowball", amount: 420000, overridden: true, systemAmount: 470550 } } },
  deal: { stage: "buyer_found", createdAt: "2026-08-31T17:00:00Z", contractPrice: 430000, assignmentFee: 13000,
    stageHistory: [{ stage: "under_contract", ts: "2026-08-31T17:00:00Z" }, { stage: "buyer_found", ts: "2026-09-03T17:00:00Z" }],
    investors: [inv("Carolyn B", "passed"), { ...inv("Glen S", "committed"), agreedPrice: { amount: 443000 } }, inv("Hung P", "sent")], feedback: [] },
};
const SETTINGS = { underwriteMode: "lowball", maoPctOfArv: 72.5, wholesaleFee: 30000 };

test("the vocabulary normalises and the buyers' reasons point at a code", () => {
  assert.equal(normalizeFellThroughCode("Buyers Passed Price"), "buyers_passed_price");
  assert.equal(normalizeFellThroughCode("nonsense"), "");
  assert.ok(FELL_THROUGH_CODES.includes("seller_backed_out"));
  assert.equal(codeFromPassReasons([]), "no_buyer_response");
  assert.equal(codeFromPassReasons([{ code: "timing", count: 2 }]), "other");
  // rehab + condition pool together and beat a tie with area
  assert.equal(codeFromPassReasons([{ code: "area", count: 2 }, { code: "rehab_scope", count: 2 }, { code: "condition", count: 1 }]), "buyers_passed_rehab");
  assert.equal(codeFromPassReasons([{ code: "price", count: 3 }, { code: "area", count: 1 }]), "buyers_passed_price");
});

test("the buyer ceiling is the 70% rule off the offer's own snapshot, never the asking price", () => {
  const c = buyerCeiling({ offer: bellevue, settings: SETTINGS });
  assert.equal(c.computable, true);
  assert.equal(c.source, "offer_snapshot");
  assert.equal(c.pct, 70);                      // the snapshot's 70, not the location's 72.5
  assert.equal(c.noFee, 1595000);               // 0.7 × 2.45M − 120k
  assert.equal(c.withFee, 1550000);             // minus the 45k fee on the deal
  const noArv = buyerCeiling({ offer: { calc: { inputs: { askingPrice: 500000, arv: 0, repairs: 10000 } } } });
  assert.equal(noArv.computable, false);
  const live = buyerCeiling({ offer: { arv: 700000, repairs: 0 }, settings: SETTINGS, fee: 30000 });
  assert.equal(live.source, "location_settings");
  assert.equal(live.noFee, 507500);
  assert.match(live.note, /no repair estimate/);
  const override = buyerCeiling({ offer: bellevue, pct: 65 });
  assert.equal(override.noFee, 1472500);
});

test("the scorecard says how far over the line each deal was", () => {
  const b = dealScorecard({ offer: bellevue, settings: SETTINGS });
  assert.equal(b.outcome, "fell_through");
  assert.equal(b.buyerPrice, 1895000);
  assert.equal(b.gap, 300000);
  assert.equal(b.gapPctOfArv, 12.2);
  assert.equal(b.overCeiling, true);
  assert.equal(b.days.underContract, 8);
  assert.equal(b.buyers.contacted, 5);
  assert.equal(b.buyers.passed, 3);
  assert.equal(b.buyers.silent, 2);
  assert.equal(b.buyers.source, "record");
  assert.equal(b.fellThroughCode, "no_buyer_response");   // nobody coded a reason on the record

  const e = dealScorecard({ offer: edmonds, settings: SETTINGS });
  assert.equal(e.gap, 29000);                              // 489k asked vs 460k (70% × 700k − 30k)
  assert.equal(e.underwrite.firstOffer, 465568);
  assert.equal(e.underwrite.climb, 480000 - 465568);
  assert.equal(e.underwrite.revisions, 4);
  assert.equal(e.fellThroughCode, "buyers_passed_rehab");
  // Since the 2026-10-02 split: Denis V's "busy rd", filed once as area and
  // once as condition, is one street complaint; Richard R's "aggressive on
  // the resale price" is an ARV objection, not a price one.
  assert.deepEqual(e.buyers.codedReasons.map((r) => `${r.code}:${r.count}`), ["rehab_scope:2", "area:1", "arv:1", "location:1"]);
  assert.equal(e.days.toFirstPass, 3.9);

  const v = dealScorecard({ offer: vashon, settings: SETTINGS });
  assert.equal(v.outcome, "closed");
  assert.ok(v.gap <= 8000, `vashon gap ${v.gap}`);
  const s = dealScorecard({ offer: snohomish, settings: SETTINGS });
  assert.equal(s.overCeiling, false);
  assert.equal(s.underwrite.overridden, true);
  assert.equal(s.underwrite.systemAmount, 470550);
});

test("a feedback package sharpens the buyer counts and the reasons", () => {
  const feedback = {
    generatedAt: "2026-09-10T00:00:00Z",
    funnel: { contacted: 40, replied: 14, passed: 10, silent: 26, committed: 0 },
    objections: [{ code: "price", label: "Price too high", count: 2, buyers: [{ contactId: "x1", name: "Rich R", quote: "aggressive on the resale", at: "2026-09-09T00:42:00Z" }, { contactId: "x2", name: "Al C", quote: "closer to 440", at: "2026-09-09T01:00:00Z" }] }],
    askedFor: [{ contactId: "x2", amount: 440000 }, { contactId: "x3", amount: 450000 }],
    buyers: [{ contactId: "x1", repliedAt: "2026-09-05T00:00:00Z", passed: true }, { contactId: "x2", repliedAt: "2026-09-04T20:00:00Z", passed: false }],
  };
  const e = dealScorecard({ offer: edmonds, settings: SETTINGS, feedback });
  assert.equal(e.buyers.contacted, 40);
  assert.equal(e.buyers.source, "threads");
  assert.equal(e.buyers.replyRate, 35);
  assert.deepEqual(e.buyers.askedFor, { n: 2, min: 440000, median: 445000, max: 450000 });
  assert.equal(e.days.toFirstReply, 0.1);
  // "aggressive on the resale" reads as ARV; "closer to 440" stays price.
  assert.ok(e.buyers.codedReasons.find((r) => r.code === "arv").count >= 2);
  assert.ok(e.buyers.codedReasons.find((r) => r.code === "price").count >= 1);
});

test("the post-mortem reads the agent thread for the numbers and the no", () => {
  const thread = [
    "[2026-08-10 21:32] US sms: Can you send the all-in number for 10836 NE 12th Pl?",
    "[2026-08-11 00:35] THEM sms: $1.85.... which would include drywall and paint. That's my breakeven with excise tax",
    "[2026-08-11 01:18] THEM sms: That's about it man 1,835,000",
    "[2026-08-11 01:22] US sms: $1.835M +$120K to finish",
    "[2026-08-12 10:00] THEM sms: How are we looking?",
    "[2026-08-18 17:00] US sms: Our buyers couldn't make the numbers work at this price, we have to pass.",
    "[2026-08-18 17:30] THEM call TRANSCRIPT:",
    "Speaker 1: I understand, the buyers wanted it closer to 1.6.",
    "Speaker 2: Ok thanks anyway.",
  ].join("\n");
  const pm = buildPostMortem({ offer: bellevue, settings: SETTINGS, agentThread: thread, events: [
    { type: "blast_sent", at: "2026-08-11T03:00:00Z", contactId: "b1" }, { type: "blast_sent", at: "2026-08-11T03:00:00Z", contactId: "b2" },
    { type: "investor_passed", at: "2026-08-12T03:00:00Z", contactId: "b1", party: "investor" },
  ] });
  assert.equal(pm.version, 1);
  assert.equal(pm.scorecard.gap, 300000);
  assert.equal(pm.negotiation.sellerNamedPrice, true);
  assert.equal(pm.negotiation.sellerNamedAt, "2026-08-11T00:35:00.000Z");
  const agentLines = pm.negotiation.exchange.filter((x) => x.who === "agent");
  assert.ok(agentLines.some((x) => x.amounts.includes(1850000)), "reads $1.85 as 1.85M on a $2M house");
  assert.ok(agentLines.some((x) => x.amounts.includes(1835000)));
  assert.ok(pm.negotiation.exchange.some((x) => x.channel === "call" && /closer to 1.6/.test(x.text)));
  assert.ok(!pm.negotiation.exchange.some((x) => /How are we looking/.test(x.text)), "chatter without money or a no is not the negotiation");
  assert.equal(pm.eventCounts.blast_sent, 2);
  assert.ok(!pm.timeline.some((t) => t.type === "blast_sent"), "blasts are counted, not listed");
  assert.ok(pm.timeline.some((t) => t.type === "deal_stage" && t.data.stage === "fell_through"));
  assert.equal(pm.analysis, null);
  assert.equal(pm.sources.agentThreadChars, thread.length);
});

test("an analysis is trimmed to the shape the page renders", () => {
  assert.equal(normalizeAnalysis(null), null);
  assert.equal(normalizeAnalysis({ rootCauses: [] }), null);
  const a = normalizeAnalysis({
    rootCauses: [{ code: "buyers_passed_price", weight: 1.7, evidence: [{ who: "buyer", quote: "closer to 1.6" }, { who: "martian", quote: "x" }] }, { code: "bogus" }],
    agentSide: { narrative: "We took his break-even.", concessions: [{ at: "2026-08-11", from: 1934755, to: 1850000, why: "his number" }] },
    whatWouldHaveSold: { price: "1595000", basis: "70% rule" }, lessons: ["Run the line first", ""], by: "session",
  });
  assert.equal(a.rootCauses.length, 1);
  assert.equal(a.rootCauses[0].weight, 1);
  assert.equal(a.rootCauses[0].evidence[1].who, "buyer");
  assert.equal(a.whatWouldHaveSold.price, 1595000);
  assert.deepEqual(a.lessons, ["Run the line first"]);
  assert.equal(a.by, "session");
});

/* ---------- what buyers actually paid (2026-11-09) ---------- */

// The scorecard used contract + asked fee as "what it sold for", so the fee
// lesson compared the setting with itself and none of the committed buyers'
// prices ever reached it.
const sold = (id, street, { fee = 30000, source, outcome, agreed, stage = "closed" } = {}) => ({
  id, address: `${street}, Kent, WA 98030`, cashAmount: 300000,
  calc: { inputs: { askingPrice: 0, arv: 520000, repairs: 60000 }, settings: snap(), offers: { cash: { mode: "lowball", amount: 300000 } } },
  deal: { stage, createdAt: "2026-10-01T18:00:00Z", contractPrice: 300000, assignmentFee: fee, ...(source ? { assignmentFeeSource: source } : {}), ...(outcome ? { outcome } : {}),
    stageHistory: [{ stage: "under_contract", ts: "2026-10-01T18:00:00Z" }, { stage, ts: "2026-10-20T18:00:00Z" }],
    investors: [{ ...inv("Wren Q", "committed"), ...(agreed ? { agreedPrice: { amount: agreed } } : {}) }], feedback: [] },
});

test("a deal whose buyer paid 12K over contract shows a 12K fee", () => {
  const agreed = dealScorecard({ offer: sold("o-a", "88 Juniper Way", { agreed: 312000, stage: "buyer_found" }), settings: SETTINGS });
  assert.equal(agreed.buyerPrice, 312000);
  assert.equal(agreed.realizedFee, 12000);
  assert.equal(agreed.buyerPriceSource, "agreed");
  assert.equal(agreed.askedPrice, 330000, "what buyers were asked stays contract + fee");
  // What the closing recorded beats what was agreed.
  const closed = dealScorecard({ offer: sold("o-b", "90 Juniper Way", { agreed: 312000, outcome: { buyerContactId: "c-wren-q", price: 315000, closedAt: "2026-10-30" } }), settings: SETTINGS });
  assert.deepEqual([closed.buyerPrice, closed.realizedFee, closed.buyerPriceSource], [315000, 15000, "outcome"]);
  // An assignment a person made names the price the buyer signed.
  const paper = sold("o-c", "92 Juniper Way");
  paper.assignment = { fields: { totalPrice: 318000 }, generatedAt: "2026-10-12T18:00:00Z" };
  assert.deepEqual([dealScorecard({ offer: paper }).buyerPrice, dealScorecard({ offer: paper }).realizedFee], [318000, 18000]);
});

test("a fee filled in from the setting at promote is left out of the fee lesson", () => {
  const fromSetting = dealScorecard({ offer: sold("o-d", "14 Larch Ct", { fee: 30000 }), settings: SETTINGS });
  assert.equal(fromSetting.realizedFee, null);
  assert.equal(fromSetting.buyerPrice, null, "nobody recorded what the buyer paid");
  assert.equal(fromSetting.allInPctOfArv, null, "so it says nothing about the 70% line");
  // The machine's own assignment draft at commit is the setting again, not a price.
  const drafted = sold("o-e", "16 Larch Ct", { fee: 30000 });
  drafted.deal.paperwork = { assignmentDraftedAt: "2026-10-12T18:00:00.000Z", for: "c-wren-q" };
  drafted.assignment = { fields: { totalPrice: 330000 }, generatedAt: "2026-10-12T18:00:01.000Z" };
  assert.equal(dealScorecard({ offer: drafted }).realizedFee, null);

  const controls = [
    fromSetting,
    dealScorecard({ offer: drafted, settings: SETTINGS }),
    dealScorecard({ offer: sold("o-f", "18 Larch Ct", { outcome: { price: 312000 } }), settings: SETTINGS }),
    dealScorecard({ offer: sold("o-g", "20 Larch Ct", { fee: 14000, source: "you" }), settings: SETTINGS }),
  ];
  const fee = lessons({ postMortems: [], controls, settings: SETTINGS }).recommendations.find((r) => r.id === "fee_reality");
  assert.ok(fee, "two real fees under half the setting");
  assert.deepEqual(fee.suggestedSettings, { wholesaleFee: 13000 });
  assert.match(fee.evidence[0], /18 Larch Ct \$12,000, 20 Larch Ct \$14,000$/);
  assert.ok(!/14 Larch Ct|16 Larch Ct/.test(fee.evidence.join(" ")), "the setting's own fee is not evidence");
});

test("what a buyer said the house is worth rides on the scorecard beside ours", () => {
  const o = sold("o-h", "22 Larch Ct", { stage: "fell_through" });
  o.deal.buyerRead = { arv: 480000, rehab: 95000, price: 280000 };
  const s = dealScorecard({ offer: o, settings: SETTINGS });
  assert.deepEqual(s.buyerRead, { arv: 480000, rehab: 95000, price: 280000, ourArvOverPct: 8.3, ourRehabUnderPct: 36.8 });
  assert.equal(s.buyerPrice, 330000, "a deal that died is scored on what buyers were asked");
});

test("lessons across the five deals name the line, the model, the fee and the rehab", () => {
  const pms = [bellevue, edmonds, seattle].map((offer) => buildPostMortem({ offer, settings: SETTINGS }));
  const controls = [vashon, snohomish].map((offer) => dealScorecard({ offer, settings: SETTINGS }));
  const L = lessons({ postMortems: pms, controls, settings: SETTINGS });
  assert.equal(L.sample.failed, 3);
  assert.equal(L.sample.controls, 2);
  const ids = L.recommendations.map((r) => r.id);
  assert.ok(ids.includes("ceiling_rule"));
  assert.ok(ids.includes("underwrite_mode"));
  assert.ok(ids.includes("mao_pct"));
  assert.ok(ids.includes("fee_reality"));
  assert.ok(ids.includes("rehab_floor"));
  assert.ok(ids.includes("no_climbing"));
  assert.ok(ids.includes("silent_majority"));
  assert.equal(L.recommendations.find((r) => r.id === "ceiling_rule").confidence, "high");
  assert.deepEqual(L.recommendations.find((r) => r.id === "underwrite_mode").suggestedSettings, { underwriteMode: "mao" });
  assert.deepEqual(L.recommendations.find((r) => r.id === "mao_pct").suggestedSettings, { maoPctOfArv: 70 });
  const fee = L.recommendations.find((r) => r.id === "fee_reality").suggestedSettings.wholesaleFee;
  assert.ok(fee >= 10000 && fee <= 15000, `fee ${fee}`);
  const gapMetric = L.metrics.find((m) => m.key === "gapPctOfArv");
  assert.equal(gapMetric.separates, true);
  assert.ok(gapMetric.failed.median > 1 && gapMetric.controls.median < 1);
  assert.ok(!/\$/.test(L.digest), "the digest carries no dollar figures");
  assert.match(L.digest, /% of ARV/);
  assert.equal(L.current.maoPctOfArv, 72.5);
});

test("a seller's number becoming ours is its own lesson", () => {
  const thread = "[2026-08-11 00:35] THEM sms: $1.85 is my breakeven\n";
  const pm = buildPostMortem({ offer: bellevue, settings: SETTINGS, agentThread: thread });
  const L = lessons({ postMortems: [pm], controls: [], settings: SETTINGS });
  const r = L.recommendations.find((x) => x.id === "seller_named_price");
  assert.ok(r);
  assert.match(r.evidence[0], /named \$1,850,000/);
  // Our own counter coming back through the agent is not the seller naming a price.
  const relay = "[2026-08-30 20:20] US sms: Can we counter at $430k?\n[2026-08-30 23:19] THEM sms: They verbally accepted our counter at 430k\n";
  assert.equal(buildPostMortem({ offer: snohomish, settings: SETTINGS, agentThread: relay }).negotiation.sellerNamedPrice, false);
  // Nothing to say when nothing died.
  const none = lessons({ postMortems: [], controls: [dealScorecard({ offer: vashon })], settings: SETTINGS });
  assert.ok(!none.recommendations.some((x) => x.id === "ceiling_rule"));
});

test("money in a text is read the way the reply agent reads it, floored at five figures", () => {
  assert.deepEqual(amountsIn("closer to 440k, maybe $1,835,000 or 1.6m"), [440000, 1835000, 1600000]);
  assert.deepEqual(amountsIn("call me at 5pm, 98026"), []);
});

// The buyer-view checks, tuned from what buyers said (2026-10-02).
const sc = (over = {}) => ({ street: "1 A St", outcome: "fell_through", buyers: { codedReasons: [], contacted: 10, passed: 5, silent: 5 }, days: {}, underwrite: {}, ...over });

test("buyers passing on what the checks would catch recommend turning them on", () => {
  const e = dealScorecard({ offer: edmonds, settings: SETTINGS });
  const out = lessons({ postMortems: [{ scorecard: e, street: "22018 76th Avenue West" }], controls: [], settings: SETTINGS });
  const r = out.recommendations.find((x) => x.id === "buyer_view_on");
  assert.ok(r, out.recommendations.map((x) => x.id).join(","));
  assert.equal(r.suggestedSettings.underwriteChecks.enabled, true);
  assert.match(r.evidence[0], /2 buyer passes on the rehab, 1 on the ARV, 1 on the street/);
  assert.equal(out.current.underwriteChecks.enabled, false);
});

test("buyers still naming the street after a cut deepen it; cut houses that sold quietly ease it", () => {
  const on = { ...SETTINGS, underwriteChecks: { enabled: true } };
  const failedCut = sc({ checks: { arvCutPct: -5 }, buyers: { codedReasons: [{ code: "location", count: 2 }], contacted: 10, passed: 5, silent: 5 } });
  const deeper = lessons({ postMortems: [{ scorecard: failedCut }], controls: [], settings: on }).recommendations.find((x) => x.id === "site_cut_deeper");
  assert.equal(deeper.suggestedSettings.underwriteChecks.site.busyRoadPct, -7);
  const soldCut = (n) => sc({ street: `${n} B St`, outcome: "closed", checks: { arvCutPct: -5 }, buyers: { codedReasons: [{ code: "price", count: 1 }], contacted: 5, passed: 1, silent: 0 } });
  const lighter = lessons({ postMortems: [], controls: [soldCut(1), soldCut(2)], settings: on }).recommendations.find((x) => x.id === "site_cut_lighter");
  assert.equal(lighter.suggestedSettings.underwriteChecks.site.busyRoadPct, -4);
});

// 2026-12-05 audit: the auto-written digest said "deals that fell through
// asked buyers for 58.5% of ARV; deals that sold asked 63.5%" while the
// metric itself said it did not separate the two (sold deals asked MORE), so
// the line read as "asking more sells".
test("the digest does not compare groups the metric cannot tell apart", () => {
  const pms = [bellevue, edmonds, seattle].map((offer) => buildPostMortem({ offer, settings: SETTINGS }));
  const sold = [vashon, snohomish, vashon].map((offer) => dealScorecard({ offer, settings: SETTINGS }));
  const failedAt = (pcts) => pms.map((pm, i) => ({ ...pm, scorecard: { ...pm.scorecard, buyerPctOfArv: pcts[i] } }));
  const soldAt = (pcts) => sold.map((x, i) => ({ ...x, buyerPctOfArv: pcts[i] }));
  const blurred = lessons({ postMortems: failedAt([57, 58.5, 60]), controls: soldAt([62, 63.5, 65]), settings: SETTINGS });
  assert.equal(blurred.metrics.find((m) => m.key === "buyerPctOfArv").separates, false);
  assert.doesNotMatch(blurred.digest, /fell through asked buyers/);
  // When it does tell them apart, the line stays.
  const apart = lessons({ postMortems: failedAt([70, 72, 74]), controls: soldAt([60, 62, 64]), settings: SETTINGS });
  assert.equal(apart.metrics.find((m) => m.key === "buyerPctOfArv").separates, true);
  assert.match(apart.digest, /Deals that fell through asked buyers for 72% of ARV; deals that sold asked 62%\./);
});

// Audit 2026-12-10 (ARC-02, L9): with the offer engine pricing, Lessons still
// read the old calculator's 75% and fee, and the digest said 75%.
test("in engine mode the lessons read the engine's line and say the old dials change hand pricing only", () => {
  const ENGINE = { ...SETTINGS, maoPctOfArv: 75, autoUnderwriteMode: "engine", pricingV2: { maoPct: 70, targetFee: 30000, minFee: 15000 } };
  const pms = [bellevue, edmonds, seattle].map((offer) => buildPostMortem({ offer, settings: ENGINE }));
  const controls = [vashon, snohomish].map((offer) => dealScorecard({ offer, settings: ENGINE }));
  const L = lessons({ postMortems: pms, controls, settings: ENGINE });
  assert.match(L.digest, /The engine walks away at 70% of ARV less rehab and the fee\./);
  assert.doesNotMatch(L.digest, /75%/, "the digest says the engine's line, not the old 75%");
  assert.match(L.recommendations.find((r) => r.id === "ceiling_rule").title, /at or under the engine's 70% of ARV/);
  for (const id of ["mao_pct", "fee_reality", "underwrite_mode"]) {
    const r = L.recommendations.find((x) => x.id === id);
    assert.equal(r.affects, "hand", id);
    assert.match(r.affectsNote, /Hand pricing only: the offer engine prices at 70% of ARV less rehab, opens with a \$30,000 fee and walks away at \$15,000/, id);
  }
  assert.equal(L.recommendations.find((r) => r.id === "rehab_floor").affects, undefined, "a process lesson names no dial");
  assert.deepEqual(L.current.engine, { maoPct: 70, targetFee: 30000, minFee: 15000 });
  assert.match(L.engineLine.text, /^Buyers paid 70\.9% of ARV all-in on the deals that sold \(2\); the engine prices at 70%\./);
  assert.match(L.engineLine.text, /Fees buyers paid: \$14,000 at the median; the engine opens with \$30,000 and walks away at \$15,000\./);
  // The old calculator's mode: the dials drive every offer, and there is no engine line.
  const old = lessons({ postMortems: pms, controls, settings: SETTINGS });
  assert.equal(old.recommendations.find((r) => r.id === "mao_pct").affects, "all");
  assert.equal(old.engineLine, null);
  assert.equal(old.current.engine, null);
});

// Review of PR #42: the engine's 70% went into the digest as "Buyers pay at
// most about 70%", while the deals that sold paid between 70% and 75%. The
// second round then put 72.5%, the median of the deals' old ceilings, into the
// rule as the line to compute; no setting holds 72.5%.
test("in engine mode the buyer line to compute is the engine's own %, not a median of old ceilings no setting holds", () => {
  const at = (pct) => (o) => ({ ...o, calc: { ...o.calc, settings: { ...o.calc.settings, maoPctOfArv: pct } } });
  const ENGINE = { ...SETTINGS, maoPctOfArv: 75, autoUnderwriteMode: "engine", pricingV2: { maoPct: 70, targetFee: 30000, minFee: 15000 } };
  // Measured at 75, 72.5 and 70: a median of 72.5 that is neither the calculator's dial nor the engine's.
  const pms = [[bellevue, 75], [edmonds, 72.5], [seattle, 70]].map(([o, pct]) => buildPostMortem({ offer: at(pct)(o), settings: ENGINE }));
  const controls = [vashon, snohomish].map((o) => dealScorecard({ offer: at(75)(o), settings: ENGINE }));
  const L = lessons({ postMortems: pms, controls, settings: ENGINE });
  const rule = L.recommendations.find((r) => r.id === "ceiling_rule");
  assert.match(rule.title, /at or under the engine's 70% of ARV minus repairs/);
  assert.doesNotMatch(rule.title, /72\.5/);
  assert.match(rule.negotiationRule, /^Before any counter, compute 70% × ARV − repairs, the engine's walk-away line\./);
  assert.doesNotMatch(rule.negotiationRule, /72\.5/);
  // Each deal's evidence still says the % it was measured at.
  const ev = (street) => rule.evidence.find((l) => l.startsWith(street));
  assert.match(ev("10836 Northeast 12th Place"), /a 75% ceiling of \$/);
  assert.match(ev("22018 76th Avenue West"), /a 72\.5% ceiling of \$/);
  assert.match(ev("2010 Northeast 54th Street"), /a 70% ceiling of \$/);
  assert.doesNotMatch(L.digest, /Buyers pay at most about 70%/, "the engine's dial is not what buyers pay");
  assert.match(L.digest, /^Buyers paid about 70\.9% of ARV all-in on the deals that sold[.;] /);
  assert.match(L.digest, /The engine walks away at 70% of ARV less rehab and the fee\./);
  // The calculator's mode reads its own dial, as it did.
  const old = lessons({ postMortems: pms, controls, settings: SETTINGS });
  assert.match(old.recommendations.find((r) => r.id === "ceiling_rule").title, /^Contract price \+ fee must sit at or under 72\.5% of ARV minus repairs$/);
});

// Review of PR #42, round 2: on the 12-10 book the deals that fell through
// asked a median 73.15% all-in, under the 74.8% the deals that sold paid, and
// the digest still said they "asked more than 72.5%" beside it. Read together,
// that says asking more sells, and the digest goes to the reply agent once saved.
test("in engine mode the digest does not say the deals that fell through asked more when they asked less than the deals that sold paid", () => {
  const ENGINE = { ...SETTINGS, maoPctOfArv: 75, autoUnderwriteMode: "engine", pricingV2: { maoPct: 70, targetFee: 30000, minFee: 15000 } };
  const asked = (o, contractPrice, assignmentFee) => ({ ...o, deal: { ...o.deal, contractPrice, assignmentFee } });
  // Fell through over their own 70% ceilings, but at about 72% all-in.
  const failedOffers = [asked(bellevue, 1600000, 44000), asked(edmonds, 465000, 9000), asked(seattle, 738000, 10000)];
  const pms = failedOffers.map((offer) => buildPostMortem({ offer, settings: ENGINE }));
  // Sold at about 75% all-in.
  const controls = [
    { ...vashon, deal: { ...vashon.deal, outcome: { ...vashon.deal.outcome, price: 430000 } } },
    { ...snohomish, deal: { ...snohomish.deal, investors: snohomish.deal.investors.map((i) => (i.agreedPrice ? { ...i, agreedPrice: { amount: 470000 } } : i)) } },
  ].map((offer) => dealScorecard({ offer, settings: ENGINE }));
  const L = lessons({ postMortems: pms, controls, settings: ENGINE });
  assert.ok(L.recommendations.some((r) => r.id === "ceiling_rule"), "the deals that fell through sat over their ceilings");
  assert.equal(L.metrics.find((m) => m.key === "allInPctOfArv").separates, false);
  assert.doesNotMatch(L.digest, /fell through asked more than|fell through asked [\d.]+% all-in/, L.digest);
  assert.match(L.digest, /^Buyers paid about 7\d(\.\d)?% of ARV all-in on the deals that sold\. The engine walks away at 70% of ARV less rehab and the fee\. Our contract price plus our fee has to sit under what buyers pay\./, L.digest);
  // When the deals that fell through did ask more all-in, the digest says how much, from the data.
  const apart = lessons({ postMortems: [bellevue, edmonds, seattle].map((offer) => buildPostMortem({ offer, settings: ENGINE })), controls: [vashon, snohomish].map((offer) => dealScorecard({ offer, settings: ENGINE })), settings: ENGINE });
  assert.equal(apart.metrics.find((x) => x.key === "allInPctOfArv").separates, true);
  assert.match(apart.digest, /^Buyers paid about 70\.9% of ARV all-in on the deals that sold; the deals that fell through asked 7\d(\.\d)?% all-in\. /, apart.digest);
});

// Audit 2026-12-10 DD-3: a hand-priced offer keeps its ARV on the draft as
// the text you typed ("600,000"), with no calc. The ceiling read it as
// nothing, so two contracts were signed with it blind.
test("a hand-typed ARV with commas still gives the buyer ceiling", () => {
  const typed = { address: "12 Test Ln, Kent, WA", draft: { inputs: { arv: "600,000", repairs: "$130,000" } } };
  const c = buyerCeiling({ offer: typed, settings: { maoPctOfArv: 75, wholesaleFee: 20000 } });
  assert.equal(c.computable, true, c.reason);
  assert.equal(c.arv, 600000);
  assert.equal(c.repairs, 130000);
  assert.equal(c.noFee, 320000);                  // 0.75 × 600k − 130k
  assert.match(c.note, /typed by hand/);
  // The underwrite still wins over the draft when both are there.
  const both = buyerCeiling({ offer: { ...typed, calc: { inputs: { arv: 500000, repairs: 50000 } } }, settings: { maoPctOfArv: 75 } });
  assert.equal(both.arv, 500000);
  assert.equal(both.note, "");
  // A "450k"-style entry is read as money, never as 450 dollars.
  assert.equal(buyerCeiling({ offer: { draft: { inputs: { arv: "450k" } } }, settings: {} }).arv, 450000);
  // The scorecard reads the same ARV, so the deal counts in the ARV lessons.
  assert.equal(dealScorecard({ offer: typed, settings: {} }).arv, 600000);
});

// Review of PR #37: the hand-priced draft's own fee ("20,000" in the fee box)
// was ignored for the location's fee, so the pre-contract panel warned
// "over the buyer ceiling" on drafts that priced a smaller fee.
test("a hand-priced draft's typed fee sets the buyer ceiling, not the location's fee", () => {
  const typed = { address: "12 Test Ln, Kent, WA", draft: { feeOverride: "20,000", inputs: { arv: "600,000", repairs: "130,000" } } };
  const c = buyerCeiling({ offer: typed, settings: { maoPctOfArv: 75, wholesaleFee: 35000 } });
  assert.equal(c.fee, 20000);
  assert.equal(c.withFee, 300000);                // 320k − the typed 20k
  // A typed zero fee is a fee of zero, not "use the setting".
  assert.equal(buyerCeiling({ offer: { draft: { ...typed.draft, feeOverride: "0" } }, settings: { wholesaleFee: 35000 } }).fee, 0);
  // A blank fee box falls back to the setting.
  assert.equal(buyerCeiling({ offer: { draft: { ...typed.draft, feeOverride: "" } }, settings: { wholesaleFee: 35000 } }).fee, 35000);
  // The deal's own fee and a fee passed in both still win over the draft's.
  assert.equal(buyerCeiling({ offer: { ...typed, deal: { assignmentFee: 25000 } }, settings: {} }).fee, 25000);
  assert.equal(buyerCeiling({ offer: typed, settings: {}, fee: 10000 }).fee, 10000);
  // An underwritten offer keeps its snapshot's fee; a leftover draft fee box doesn't count.
  const priced = { ...typed, calc: { inputs: { arv: 600000, repairs: 130000 }, settings: { maoPctOfArv: 75, wholesaleFee: 30000 } } };
  assert.equal(buyerCeiling({ offer: priced, settings: {} }).fee, 30000);
});

test("land or a luxury lot typed by hand gets no flipper ceiling from its draft", () => {
  const land = { asset: { type: "land" }, draft: { inputs: { arv: "20,000,000", repairs: "11,000,000" } } };
  assert.equal(buyerCeiling({ offer: land, settings: {} }).computable, false);
  const lot = { asset: { type: "sfr", lane: "luxury" }, draft: { inputs: { arv: "2,400,000" } } };
  assert.equal(buyerCeiling({ offer: lot, settings: {} }).computable, false);
  const lotModel = { draft: { model: "lot", inputs: { arv: "2,400,000" } } };
  assert.equal(buyerCeiling({ offer: lotModel, settings: {} }).computable, false);
  assert.equal(dealScorecard({ offer: land, settings: {} }).arv, 0);
});
