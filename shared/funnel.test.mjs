// funnel.test.mjs — the report. Read-only by design; these tests mostly pin
// the counting rules, because a funnel that double-counts is worse than no
// funnel at all.

import test from "node:test";
import assert from "node:assert/strict";
import { offerFunnel, counterSpread, passReasons, followUpPerformance, priceBand } from "./funnel.js";

const h = (status, ts, extra = {}) => ({ status, ts, ...extra });
const D = (n) => `2026-09-${String(n).padStart(2, "0")}T12:00:00.000Z`;

test("an offer that was sent then countered then passed counts once in each column", () => {
  const f = offerFunnel([{ id: "o1", createdAt: D(1), cashAmount: 265000,
    statusHistory: [h("new", D(1)), h("sent", D(2)), h("countered", D(4)), h("passed", D(6))] }]);
  assert.equal(f.created, 1);
  assert.equal(f.sent, 1);
  assert.equal(f.countered, 1);
  assert.equal(f.passed, 1);
  assert.equal(f.open, 0);
});

test("an offer we walked away from is dead, counted apart from the ones they refused", () => {
  const f = offerFunnel([
    { id: "a", createdAt: D(1), statusHistory: [h("sent", D(2)), h("we_passed", D(5))] },
    { id: "b", createdAt: D(1), statusHistory: [h("sent", D(2)), h("passed", D(5))] },
  ]);
  assert.equal(f.sent, 2);
  assert.equal(f.passed, 1);
  assert.equal(f.wePassed, 1);
  assert.equal(f.open, 0);
  assert.equal(f.rates.deadOfSent, 100);
});

test("an offer sent twice is still one send", () => {
  // FIRST occurrence only — otherwise a chased offer inflates the funnel and
  // the conversion rate quietly falls as you work harder.
  const f = offerFunnel([{ id: "o1", createdAt: D(1), statusHistory: [h("sent", D(2)), h("sent", D(5))] }]);
  assert.equal(f.sent, 1);
});

test("an offer with no status history is counted from its effective status", () => {
  const f = offerFunnel([{ id: "o1", createdAt: D(1), sends: [{ ts: D(2) }] }]);
  assert.equal(f.created, 1);
  assert.equal(f.sent, 1);
});

test("a draft never counts — it never left the building", () => {
  assert.equal(offerFunnel([{ id: "o1", status: "draft", createdAt: D(1) }]).created, 0);
});

test("a promoted deal counts as accepted even when nobody wrote the status down", () => {
  const f = offerFunnel([{ id: "o1", createdAt: D(1), statusHistory: [h("sent", D(2))], deal: { stage: "under_contract", createdAt: D(5) } }]);
  assert.equal(f.accepted, 1);
  assert.equal(f.open, 0);
});

test("an offer still waiting on the agent is open", () => {
  const f = offerFunnel([{ id: "o1", createdAt: D(1), statusHistory: [h("sent", D(2))] }]);
  assert.equal(f.open, 1);
});

test("rates are per stage, not per offer", () => {
  const f = offerFunnel([
    { id: "a", createdAt: D(1), statusHistory: [h("sent", D(1)), h("countered", D(2)), h("accepted", D(3))] },
    { id: "b", createdAt: D(1), statusHistory: [h("sent", D(1)), h("countered", D(2))] },
    { id: "c", createdAt: D(1), statusHistory: [h("sent", D(1))] },
    { id: "d", createdAt: D(1), statusHistory: [h("new", D(1))] },
  ]);
  assert.equal(f.sent, 3);
  assert.equal(f.rates.counteredOfSent, 66.7);
  assert.equal(f.rates.acceptedOfCountered, 50);
});

test("an empty book returns zeroes rather than NaN rates", () => {
  const f = offerFunnel([]);
  assert.equal(f.created, 0);
  for (const v of Object.values(f.rates)) assert.equal(v, 0);
});

test("the daily series is ordered and buckets each event on its own day", () => {
  const f = offerFunnel([{ id: "o1", createdAt: D(1), statusHistory: [h("sent", D(3)), h("countered", D(2))] }]);
  assert.deepEqual(f.daily.map((d) => d.date), ["2026-09-01", "2026-09-02", "2026-09-03"]);
});

/* ---------- the spread ---------- */

test("the counter spread reads our number and theirs from the offer, not from a note", () => {
  const s = counterSpread([{ id: "o1", address: "12 Elm St", cashAmount: 250000,
    counter: { amount: 275000 }, statusHistory: [h("countered", D(3), { amount: 275000 })] }]);
  assert.equal(s.n, 1);
  assert.equal(s.items[0].liftDollars, 25000);
  assert.equal(s.items[0].liftPct, 10);
});

test("a counter recorded only on the ledger is still read", () => {
  const s = counterSpread([{ id: "o1", cashAmount: 250000, statusHistory: [h("countered", D(3), { amount: 275000 })] }]);
  assert.equal(s.n, 1);
});

test("the counter spread is empty when no counter carried a number", () => {
  assert.equal(counterSpread([{ id: "o1", cashAmount: 250000, statusHistory: [h("countered", D(3))] }]).n, 0);
});

test("the spread reports what happened after the counter", () => {
  const s = counterSpread([
    { id: "a", cashAmount: 250000, counter: { amount: 260000 }, statusHistory: [h("countered", D(2)), h("accepted", D(4))] },
    { id: "b", cashAmount: 250000, counter: { amount: 300000 }, statusHistory: [h("countered", D(2)), h("passed", D(4))] },
    { id: "c", cashAmount: 250000, counter: { amount: 270000 }, statusHistory: [h("countered", D(2))] },
  ]);
  assert.deepEqual(s.items.map((i) => i.outcome).sort(), ["accepted", "open", "passed"]);
  assert.equal(s.medianLiftPct, 8);
});

test("price bands group the book in fifty thousand dollar steps", () => {
  assert.equal(priceBand(265000), "250–300k");
  assert.equal(priceBand(0), "unknown");
});

/* ---------- pass reasons ---------- */

const dealWith = (id, address, cashAmount, feedback) => ({ id, address, cashAmount, deal: { feedback, investors: [] } });

test("pass reasons grouped by area put two Tacoma deals under one key", () => {
  const rows = [
    dealWith("a", "12 Elm St, Tacoma, WA 98404", 250000, [{ contactId: "b1", code: "price" }]),
    dealWith("b", "9 Oak Ave, Tacoma, WA 98404", 300000, [{ contactId: "b2", code: "price" }, { contactId: "b3", code: "area" }]),
    dealWith("c", "3 Fir Ln, Renton, WA 98056", 400000, [{ contactId: "b4", code: "rehab_scope" }]),
  ];
  const g = passReasons(rows, { by: "area" });
  const tacoma = g.find((x) => x.key.toLowerCase() === "tacoma");
  assert.equal(tacoma.total, 3);
  assert.equal(tacoma.byCode[0].code, "price");
  assert.equal(tacoma.byCode[0].count, 2);
});

test("pass reasons count one buyer once per deal however many places it was written", () => {
  const rows = [{ id: "a", address: "12 Elm St", cashAmount: 250000, deal: {
    feedback: [{ contactId: "b1", code: "price" }],
    investors: [{ contactId: "b1", reason: { code: "price", note: "no meat" } }],
  } }];
  assert.equal(passReasons(rows, { by: "deal" })[0].total, 1);
});

test("a reason recorded only on the investor row is still counted", () => {
  const rows = [{ id: "a", address: "12 Elm St", cashAmount: 250000, deal: {
    feedback: [], investors: [{ contactId: "b1", reason: { code: "timing" } }],
  } }];
  assert.equal(passReasons(rows)[0].byCode[0].code, "timing");
});

test("an offer that never became a deal has no pass reasons to report", () => {
  assert.deepEqual(passReasons([{ id: "a", address: "x", cashAmount: 1 }]), []);
});

/* ---------- did the nudges work ---------- */

const fu = (contactId, kind, step, at) => ({ contactId, at, data: { kind, step } });

test("a follow-up that got a reply four days later counts as replied inside a five-day window", () => {
  const r = followUpPerformance(
    [fu("c1", "offer_nudge", 3, D(1))],
    [{ contactId: "c1", at: D(5) }],
  );
  assert.equal(r[0].replied, 1);
  assert.equal(r[0].replyRate, 100);
  assert.equal(r[0].medianHoursToReply, 96);
});

test("a reply outside the window is not credited to the nudge", () => {
  const r = followUpPerformance([fu("c1", "offer_nudge", 3, D(1))], [{ contactId: "c1", at: D(20) }]);
  assert.equal(r[0].replied, 0);
});

test("something they said before the nudge is not a reply to it", () => {
  const r = followUpPerformance([fu("c1", "offer_nudge", 3, D(10))], [{ contactId: "c1", at: D(2) }]);
  assert.equal(r[0].replied, 0);
});

test("each rung is reported on its own so a ladder can be shortened", () => {
  const r = followUpPerformance(
    [fu("c1", "offer_nudge", 3, D(1)), fu("c2", "offer_nudge", 3, D(1)), fu("c3", "offer_nudge", 14, D(1))],
    [{ contactId: "c1", at: D(2) }],
  );
  assert.deepEqual(r.map((x) => [x.step, x.sent, x.replied]), [[3, 2, 1], [14, 1, 0]]);
});

test("a follow-up with no reply counts as sent and not replied", () => {
  const r = followUpPerformance([fu("c1", "blast_nudge", 2, D(1))], []);
  assert.deepEqual([r[0].sent, r[0].replied, r[0].replyRate], [1, 0, 0]);
});

test("a house that sold out from under an offer is counted on its own, not as anyone's pass, and isn't open", () => {
  const f = offerFunnel([
    { id: "a", status: "unavailable", createdAt: "2026-09-14T00:00:00Z", statusHistory: [{ status: "sent", ts: "2026-09-14T00:00:00Z" }, { status: "unavailable", ts: "2026-09-15T00:00:00Z" }] },
    { id: "b", status: "sent", createdAt: "2026-09-14T00:00:00Z", statusHistory: [{ status: "sent", ts: "2026-09-14T00:00:00Z" }] },
  ]);
  assert.equal(f.unavailable, 1);
  assert.equal(f.passed, 0);
  assert.equal(f.wePassed, 0);
  assert.equal(f.open, 1, "only the live one is still working");
  assert.equal(f.rates.deadOfSent, 50, "it ended, so it counts as dead");
});

test("why buyers passed in the last month counts each buyer once per reason per deal, by the reason their words name", async () => {
  const { passThemes } = await import("./funnel.js");
  const now = Date.parse("2026-10-02T12:00:00Z");
  const deals = [
    { id: "d1", address: "22018 76th Ave W, Edmonds, WA", deal: {
      investors: [{ contactId: "denis", reason: { code: "area", note: "busy rd", at: "2026-09-29T00:00:00Z" } }],
      feedback: [{ contactId: "denis", code: "condition", note: "Busy rd", ts: "2026-09-29T00:00:00Z" }, { contactId: "flavia", code: "rehab_scope", note: "30k rehab", ts: "2026-09-30T00:00:00Z" }],
    } },
    { id: "d2", address: "1 Old Rd, Kent, WA", deal: { feedback: [{ contactId: "x", code: "price", note: "too high", ts: "2026-07-01T00:00:00Z" }] } },
  ];
  const t = passThemes(deals, { now, days: 30 });
  assert.deepEqual(t.map((g) => [g.code, g.count]), [["location", 1], ["rehab_scope", 1]]);
  assert.deepEqual(t[0].deals, ["22018 76th Ave W"]);
});

/* ---------- counting what happened (2026-11-09) ---------- */

test("a countered float counts as sent on the Funnel tab", () => {
  // Two floats (one countered, one taken) and one written offer: three in
  // front of the agent. On 11-09 the tab read sent 1 and 100% countered.
  const f = offerFunnel([
    { id: "paper", createdAt: D(1), statusHistory: [h("new", D(1)), h("sent", D(2))] },
    { id: "f1", createdAt: D(1), status: "countered", floatSentAt: D(2), statusHistory: [h("new", D(1)), h("countered", D(3))] },
    { id: "f2", createdAt: D(1), status: "accepted", floatSentAt: D(2), statusHistory: [h("new", D(1)), h("accepted", D(4))] },
  ]);
  assert.equal(f.sent, 3);
  assert.equal(f.countered, 1);
  assert.equal(f.accepted, 1);
  assert.equal(f.rates.counteredOfSent, 33.3);
  assert.equal(f.rates.acceptedOfSent, 33.3);
});

test("a house we passed on without ever sending a number is not dead of sent", () => {
  const f = offerFunnel([
    { id: "a", createdAt: D(1), statusHistory: [h("sent", D(2)), h("passed", D(5))] },
    { id: "b", createdAt: D(1), status: "we_passed", statusHistory: [h("new", D(1)), h("we_passed", D(4))] },
    { id: "c", createdAt: D(1), status: "we_passed", proactive: { realmCheckAt: D(2) }, statusHistory: [h("new", D(1)), h("we_passed", D(4))] },
  ]);
  assert.equal(f.sent, 1);
  assert.equal(f.wePassed, 0);
  assert.equal(f.passedUnsent, 2, "the two that never reached the agent are counted on their own");
  assert.equal(f.rates.deadOfSent, 100);
});

test("each stage counts only when its own time is in the window", () => {
  const since = Date.parse(D(10));
  const f = offerFunnel([
    // Sent before the window, countered inside it: a counter, not a send.
    { id: "old", createdAt: D(1), statusHistory: [h("sent", D(2)), h("countered", D(12))] },
    // Made and sent inside it.
    { id: "new", createdAt: D(11), floatSentAt: D(11), statusHistory: [h("new", D(11))] },
  ], { since });
  assert.equal(f.created, 1);
  assert.equal(f.sent, 1);
  assert.equal(f.countered, 1);
});

test("the follow-up table reads the texts that went, and a STOP is not a reply", async () => {
  const { followUpsFromOutbox } = await import("./funnel.js");
  const rows = followUpsFromOutbox([
    { id: "d1", contactId: "c1", status: "sent", sentAt: D(1), outbound: { kind: "offer_nudge", step: 3 } },
    { id: "d2", contactId: "c2", status: "sent", sentAt: D(1), outbound: { kind: "offer_nudge", step: 3 } },
    { id: "d3", contactId: "c3", status: "dismissed", sentAt: null, outbound: { kind: "offer_nudge", step: 3 } },
    { id: "d4", contactId: "c4", status: "sent", sentAt: D(1), hasInbound: true, outbound: { kind: "offer_nudge", step: 3 } },
  ]);
  assert.equal(rows.length, 2, "a held or dismissed claim and a reply to them are not follow-ups that went");
  const r = followUpPerformance(rows, [{ contactId: "c1", at: D(2) }, { contactId: "c2", at: D(2), stop: true }]);
  assert.deepEqual([r[0].sent, r[0].replied, r[0].stopped], [2, 1, 1]);
});

test("a follow-up answered with a question and then a STOP counts as stopped, the way Follow-up counts it", () => {
  // Reports → Follow-up (shared/follow-up-engine.js attributeAnswers) and the
  // scoreboard both count a STOP in the window over a reply; the Funnel tab
  // counted whichever came first, so the same text read replied here.
  const r = followUpPerformance([fu("c1", "offer_nudge", 3, D(1))], [
    { contactId: "c1", at: D(2) },
    { contactId: "c1", at: "2026-09-02T15:00:00.000Z", stop: true },
  ]);
  assert.deepEqual([r[0].sent, r[0].replied, r[0].stopped], [1, 0, 1]);
});

/* ---------- rates that can't pass 100% (2026-12-05) ---------- */

// The audit read "dead of sent" at 103.8% (180 days) and 116.1% (90 days),
// and "accepted of countered" at 166.7% (30 days): each stage counted when
// its own time fell in the window, so an offer sent before the window that
// ended inside it was divided by this window's sends, and an offer that
// passed and then went quiet was dead twice.
test("an offer that passed and then went quiet is dead once, not twice", () => {
  const f = offerFunnel([{ id: "o1", createdAt: D(1), statusHistory: [h("sent", D(2)), h("passed", D(4)), h("no_response", D(9))] }]);
  assert.equal(f.rates.deadOfSent, 100);
  assert.deepEqual([f.cohort.sent, f.cohort.dead, f.cohort.open], [1, 1, 0]);
});

test("the funnel's rates are on the offers sent in the window, so none goes over 100%", () => {
  const since = Date.parse(D(10));
  const f = offerFunnel([
    // Sent before the window, ended inside it: events here, not in the rates.
    { id: "old1", createdAt: D(1), statusHistory: [h("sent", D(2)), h("passed", D(12))] },
    { id: "old2", createdAt: D(1), statusHistory: [h("sent", D(3)), h("accepted", D(13))] },
    { id: "old3", createdAt: D(1), statusHistory: [h("sent", D(4)), h("we_passed", D(11))] },
    // Sent inside it.
    { id: "new1", createdAt: D(11), statusHistory: [h("sent", D(11)), h("passed", D(15))] },
    { id: "new2", createdAt: D(11), statusHistory: [h("sent", D(11)), h("countered", D(12))] },
  ], { since });
  // The bars still count each stage on its own date.
  assert.deepEqual([f.sent, f.countered, f.accepted, f.passed, f.wePassed], [2, 1, 1, 2, 1]);
  // The rates are what became of the two sent in the window.
  assert.deepEqual(f.cohort, { sent: 2, countered: 1, accepted: 0, dead: 1, open: 1 });
  assert.equal(f.rates.deadOfSent, 50);
  assert.equal(f.rates.counteredOfSent, 50);
  assert.equal(f.rates.acceptedOfSent, 0);
  assert.equal(f.rates.acceptedOfCountered, 0);
  for (const [k, v] of Object.entries(f.rates)) assert.ok(v <= 100, `${k} ${v}`);
});
