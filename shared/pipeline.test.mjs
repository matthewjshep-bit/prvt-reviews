// pipeline.test.mjs — where a card lands and what gets flagged. Every case is
// a plain-object fixture and an injected clock.

import test from "node:test";
import assert from "node:assert/strict";
import { buildPipeline, draftOfferId, daysUntilYmd, ACTION_KINDS } from "./pipeline.js";
import { normalizeConversationAi } from "./conversation-ai.js";
import { urgentReasons } from "./desk.js";

const NOW = Date.parse("2026-09-08T18:00:00.000Z");
const D = (n) => new Date(NOW - n * 86400000).toISOString();
const ymd = (n) => new Date(NOW + n * 86400000).toISOString().slice(0, 10);

const CFG = normalizeConversationAi({
  enabled: true,
  parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true, steps: [3, 7, 14] } } } } },
});
const offer = (over = {}) => ({
  id: "o1", contactId: "a1", contactName: "Sarah", address: "12 Elm St, Renton, WA", cashAmount: 265000,
  status: "sent", statusAt: D(5), createdAt: D(6), sends: [{ ts: D(5), channels: ["sms"] }], ...over,
});
const draft = (over = {}) => ({
  id: "d1", contactId: "a1", contactName: "Sarah", status: "draft", party: "agent", intent: "question",
  propertyAddress: "12 Elm St, Renton, WA", createdAt: D(0), actions: [], ...over,
});
const build = (o = {}) => buildPipeline({ config: CFG, now: NOW, ...o });
const laneOf = (r, id) => r.cards.find((c) => c.id === id)?.lane;
const kinds = (r) => r.actions.map((a) => a.kind);

/* ---------- lanes ---------- */

test("a held underwrite draft lands in needs_review and produces an underwrite_held action carrying the hold reasons", () => {
  const r = build({ offers: [offer({ status: "draft", sends: [], autoUnderwrite: { jobId: "j1", held: ["only two rehabbed comps"], finishedAt: D(1) } })] });
  assert.equal(laneOf(r, "o1"), "needs_review");
  const a = r.actions.find((x) => x.kind === "underwrite_held");
  assert.ok(a);
  assert.equal(a.severity, "soon");
  assert.match(a.detail, /two rehabbed comps/);
  assert.deepEqual(a.ops.map((o) => o.key), ["open_editor", "drop"]);
});

test("a house that isn't single-family asks whether to price it at all: pass, or underwrite anyway", () => {
  const r = build({ offers: [offer({ status: "draft", sends: [], address: "1510 Maple Lane, Kent, WA",
    autoUnderwrite: { jobId: "j1", held: ["not our kind of house — a mobile home (single-family only right now)"], finishedAt: D(0) } })] });
  const a = r.actions.find((x) => x.kind === "underwrite_held");
  assert.equal(a.title, "Not single-family: 1510 Maple Lane, Kent, WA");
  assert.deepEqual(a.ops.map((o) => [o.key, o.label]), [["underwrite_anyway", "Underwrite anyway"], ["drop", "Pass on it"]]);
});

test("a house an agent named, drafted for Matt to price, is a Price it row with what they said and the listing's facts", () => {
  // Draft only (2026-10-16): the app made the draft; nothing prices it unless he does.
  const r = build({ offers: [offer({ status: "draft", sends: [], cashAmount: null, address: "4417 Somerset Ln, Everett, WA 98203",
    autoUnderwrite: { jobId: "j1", draftOnly: true, finishedAt: D(0), message: "Needs a new roof and   the kitchen is gutted",
      subjectLine: "3 bd · 1.75 ba · 1,480 sqft · built 1962 · listed $525,000",
      held: ["ready for your comps — the app made the draft, you price it"] } })] });
  assert.equal(laneOf(r, "o1"), "needs_review");
  assert.ok(!r.actions.some((x) => x.kind === "underwrite_held"), "not an underwrite that needs a look");
  const a = r.actions.find((x) => x.kind === "price_it");
  assert.ok(a);
  assert.equal(a.severity, "now");
  assert.equal(a.title, "Price it: 4417 Somerset Ln, Everett, WA 98203");
  assert.match(a.detail, /3 bd · 1\.75 ba · 1,480 sqft · built 1962 · listed \$525,000/);
  assert.match(a.detail, /they said "Needs a new roof and the kitchen is gutted"/);
  assert.deepEqual(a.ops.map((o) => [o.key, o.label]), [["open_editor", "Price it"], ["mark_we_passed", "Pass"]]);
  assert.ok(ACTION_KINDS.some((k) => k.key === "price_it"));
});

test("a drafted house Matt priced is an offer, not a Price it row", () => {
  const r = build({ offers: [offer({ status: "new", cashAmount: 311000, sends: [],
    autoUnderwrite: { jobId: "j1", draftOnly: true, finishedAt: D(1), publishedAt: D(0),
      held: ["ready for your comps — the app made the draft, you price it"] } })] });
  assert.ok(!r.actions.some((x) => x.kind === "price_it"));
});

test("a held draft a person published is a priced offer, not a look nobody took", () => {
  const r = build({ offers: [offer({ status: "new", cashAmount: 429000, sends: [], proactive: { realmCheckAt: D(1) },
    autoUnderwrite: { jobId: "j1", held: ["only 1 listing photo to scan"], finishedAt: D(1), publishedAt: D(1) } })] });
  assert.equal(laneOf(r, "o1"), "floated");
  assert.ok(!r.actions.some((x) => x.kind === "underwrite_held"));
});

test("a hand-made draft is neither a card nor an action, only a hidden count", () => {
  const r = build({ offers: [offer({ status: "draft", sends: [] })] });
  assert.equal(r.cards.length, 0);
  assert.equal(r.actions.length, 0);
  assert.equal(r.counts.hidden.drafts, 1);
});

test("a new offer with a take-check stamp is floated, and the chip says which float", () => {
  const r = build({ offers: [offer({ status: "new", sends: [], proactive: { takeCheckAt: D(1) } })] });
  assert.equal(laneOf(r, "o1"), "floated");
  assert.ok(r.cards[0].chips.some((c) => c.label === "floated: take"));
  const r2 = build({ offers: [offer({ status: "new", sends: [], proactive: { takeCheckAt: D(2), realmCheckAt: D(1) } })] });
  assert.ok(r2.cards[0].chips.some((c) => c.label === "floated: realm"));
});

test("a new AI offer with nothing floated is ready and asks to be floated", () => {
  const r = build({ offers: [offer({ status: "new", sends: [], autoUnderwrite: { jobId: "j1", passed: true } })] });
  assert.equal(laneOf(r, "o1"), "ready");
  const a = r.actions.find((x) => x.kind === "offer_ready");
  assert.ok(a);
  assert.ok(a.ops.some((o) => o.key === "float_take"));
});

test("a hand-made unsent offer is ready but is not nagged to be floated", () => {
  // Priced this morning: yours to send in your own time.
  const r = build({ offers: [offer({ status: "new", sends: [], statusAt: D(0.2), createdAt: D(0.2) })] });
  assert.equal(laneOf(r, "o1"), "ready");
  assert.equal(kinds(r).includes("offer_ready"), false);
});

// 2026-10-02: seven hand-made offers sat in "Not sent" for days with no row
// anywhere. 2026-10-20, no Today (Matt: "I price it, the bot does the rest"):
// a day on, with nothing of ours gone out and no word from Matt to them since,
// the timer floats his number the way it floats the machine's.
test("a number Matt priced by hand goes to the agent a day on, without a second press", async () => {
  const { timerMoves } = await import("./pipeline.js");
  const TIMED = normalizeConversationAi({ enabled: true, driver: { timers: { enabled: true } } });
  const r = build({ config: TIMED, offers: [offer({ status: "new", sends: [] })] });
  const a = r.actions.find((x) => x.kind === "offer_ready");
  assert.ok(a, "a row");
  assert.equal(a.handMade, true);
  const moves = timerMoves(r.actions, { config: TIMED, now: NOW });
  assert.deepEqual(moves.map((m) => [m.move, m.offerId, m.due]), [["float", "o1", true]]);
  // Our number already went out some other way: not a row.
  assert.equal(kinds(build({ offers: [offer({ status: "new", sends: [], followUps: [{ kind: "offer_nudge", step: 3, at: D(2) }] })] })).includes("offer_ready"), false);
  assert.equal(kinds(build({ offers: [offer({ status: "new", sends: [], proactive: { realmCheckAt: D(2) } })] })).includes("offer_ready"), false);
});

test("a hand-priced number Matt texted or talked through himself since is not floated a second time", async () => {
  const { timerMoves } = await import("./pipeline.js");
  const TIMED = normalizeConversationAi({ enabled: true, driver: { timers: { enabled: true } } });
  const o = offer({ status: "new", sends: [] });
  const texted = build({ config: TIMED, offers: [o], events: [{ type: "hand_reply", contactId: o.contactId, at: D(0.5), data: { via: "ghl" } }] });
  assert.match(texted.actions.find((x) => x.kind === "offer_ready")?.why || "", /you texted them yourself/);
  assert.equal(timerMoves(texted.actions, { config: TIMED, now: NOW }).length, 0);
  const called = build({ config: TIMED, offers: [o], events: [{ type: "call_summary", contactId: o.contactId, at: D(0.5), data: { durationSec: 240, transcribed: true } }] });
  assert.equal(timerMoves(called.actions, { config: TIMED, now: NOW }).length, 0, "a call that connected");
});

test("a sent offer with two rungs fired shows step 2 of 3", () => {
  const r = build({ offers: [offer({ followUps: [{ kind: "offer_nudge", step: 3, at: D(2) }, { kind: "offer_nudge", step: 7, at: D(0) }], statusAt: D(8), sends: [{ ts: D(8) }] })] });
  assert.equal(laneOf(r, "o1"), "sent");
  assert.ok(r.cards[0].chips.some((c) => c.label === "step 2 of 3"), JSON.stringify(r.cards[0].chips));
});

test("a sent offer whose non-repeating ladder ran out with no reply is a ladder_exhausted action", () => {
  const plain = normalizeConversationAi({ enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true, steps: [3, 7, 14], repeatEvery: 0 } } } } } });
  const r = buildPipeline({ config: plain, now: NOW, offers: [offer({ sends: [{ ts: D(20) }], statusAt: D(20),
    followUps: [3, 7, 14].map((s) => ({ kind: "offer_nudge", step: s, at: D(20 - s) })) })] });
  assert.ok(r.cards[0].chips.some((c) => c.label === "ladder done"));
  const a = r.actions.find((x) => x.kind === "ladder_exhausted");
  assert.ok(a);
  assert.match(a.title, /3 follow-ups, no reply/);
  assert.ok(a.ops.some((o) => o.key === "mark_no_response"));
});

test("a reply from the agent after the ladder ran out cancels the nag and shows they replied", () => {
  const r = build({
    offers: [offer({ sends: [{ ts: D(20) }], statusAt: D(20), followUps: [3, 7, 14].map((s) => ({ kind: "offer_nudge", step: s, at: D(20 - s) })) })],
    events: [{ type: "text_summary", contactId: "a1", at: D(1) }],
  });
  assert.equal(kinds(r).includes("ladder_exhausted"), false);
  assert.ok(r.cards[0].chips.some((c) => c.key === "replied"));
});

test("with the ladder off, a sent offer silent for two weeks is only an fyi", () => {
  const r = buildPipeline({ config: normalizeConversationAi({ enabled: true }), now: NOW,
    offers: [offer({ sends: [{ ts: D(16) }], statusAt: D(16) })] });
  const a = r.actions.find((x) => x.kind === "gone_quiet");
  assert.ok(a);
  assert.equal(a.severity, "fyi");
});

test("an offer past its expiry date stays in its lane with no expiry chip or queue item", () => {
  const r = build({ offers: [offer({ expiresAt: D(2) })] });
  assert.equal(laneOf(r, "o1"), "sent");
  assert.equal(r.cards[0].deadReason, null);
  assert.equal(r.counts.hidden.dead, 0);
  assert.equal(r.counts.lanes.sent, 1);
  assert.ok(!r.cards[0].chips.some((c) => c.key === "expired" || c.key === "expiring"));
  assert.ok(!r.actions.some((a) => /expir/.test(a.kind)));
  assert.ok(!ACTION_KINDS.some((k) => /expir/.test(k.key)), "the queue has no expiry groups");
});

test("the date on an offer never stops a finished, non-repeating ladder from asking for a human", () => {
  const cfg = normalizeConversationAi({ enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true, steps: [3, 7, 14], repeatEvery: 0 } } } } } });
  const r = buildPipeline({ config: cfg, now: NOW, offers: [offer({ expiresAt: D(2), sends: [{ ts: D(20) }], statusAt: D(20),
    followUps: [{ kind: "offer_nudge", step: 3 }, { kind: "offer_nudge", step: 7 }, { kind: "offer_nudge", step: 14 }] })] });
  assert.deepEqual(kinds(r), ["ladder_exhausted"]);
});

test("a repeating offer ladder never runs out, so it never asks for a human", () => {
  const cfg = normalizeConversationAi({ enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true, steps: [3, 7, 14] } } } } } });
  const r = buildPipeline({ config: cfg, now: NOW, offers: [offer({ sends: [{ ts: D(40) }], statusAt: D(40),
    followUps: [{ kind: "offer_nudge", step: 3 }, { kind: "offer_nudge", step: 7 }, { kind: "offer_nudge", step: 14 }] })] });
  assert.ok(!kinds(r).includes("ladder_exhausted"));
});

test("an expired unsent offer stays in Not sent, like the offers tab", () => {
  const r = build({ offers: [offer({ status: "new", sends: [], expiresAt: D(2) })] });
  assert.equal(laneOf(r, "o1"), "ready");
  assert.equal(r.counts.hidden.dead, 0);
});

test("an offer expiring in five days is just an offer out", () => {
  const r = build({ offers: [offer({ expiresAt: new Date(NOW + 5.5 * 86400000).toISOString() })] });
  assert.equal(laneOf(r, "o1"), "sent");
  assert.ok(!r.cards[0].chips.some((c) => /expire/.test(c.label)));
  assert.ok(!r.actions.some((a) => /expir/.test(a.kind)));
});

test("an offer in no_response is hidden from lanes but counted", () => {
  const r = build({ offers: [offer({ status: "no_response" })] });
  assert.equal(laneOf(r, "o1"), "dead");
  assert.equal(r.counts.hidden.dead, 1);
  assert.equal(r.actions.length, 0);
});

/* ---------- deals ---------- */

const deal = (over = {}, dealOver = {}) => offer({
  status: "accepted", deal: { stage: "under_contract", createdAt: D(4), stageHistory: [{ stage: "under_contract", ts: D(4) }],
    contractPrice: 265000, assignmentFee: 30000, investors: [], feedback: [], ...dealOver }, ...over,
});

test("a deal closing in 5 days is soon; a deal that was due three days ago is now", () => {
  const soon = build({ offers: [deal({}, { closingDate: ymd(5) })] });
  assert.equal(soon.actions.find((a) => a.kind === "closing_soon")?.severity, "soon");
  assert.ok(soon.cards[0].chips.some((c) => c.label === "closes in 5d"));
  const late = build({ offers: [deal({}, { closingDate: ymd(-3) })] });
  const a = late.actions.find((x) => x.kind === "closing_soon");
  assert.equal(a.severity, "now");
  assert.match(a.title, /3d ago/);
});

test("an investor with a blast and a later dataroom view shows as opened, matched by street line", () => {
  const r = build({
    offers: [deal()],
    events: [
      { type: "blast_sent", contactId: "b1", address: "12 Elm St", at: D(3) },            // no offerId, street-line label
      { type: "dataroom_viewed", contactId: "b1", offerId: "o1", at: D(1), data: { viewCount: 2 } },
      { type: "blast_sent", contactId: "b2", address: "12 Elm St", at: D(3) },
    ],
  });
  const inv = r.cards[0].deal.investors;
  assert.deepEqual(inv.map((i) => [i.contactId, i.state]), [["b1", "opened"], ["b2", "blasted"]]);
  assert.equal(inv[0].viewCount, 2);
});

// 2026-10-02 review: after buyer found every stage move was by hand, and
// nothing said when the assignment had come back signed.
test("a signed assignment asks to move the deal to assigned", async () => {
  const { normalizeChecklist } = await import("./deal-checklist.js");
  const checklist = normalizeChecklist(null);
  const signed = { ...checklist, items: checklist.items.map((i) => (i.id === "assignment_signed" ? { ...i, done: true, doneAt: D(0) } : i)) };
  const r = build({ offers: [deal({}, { stage: "buyer_found", checklist: signed, investors: [{ contactId: "b1", name: "Ray", status: "committed" }] })] });
  const lag = r.actions.find((a) => a.kind === "stage_lag");
  assert.ok(lag, "a row");
  assert.match(lag.title, /assignment is signed/);
  assert.equal(lag.advanceTo, "assigned");
  assert.equal(lag.ops[0].label, "Move to assigned");
  // Not signed yet: nothing to move.
  const notYet = build({ offers: [deal({}, { stage: "buyer_found", checklist, investors: [{ contactId: "b1", name: "Ray", status: "committed" }] })] });
  assert.equal(kinds(notYet).includes("stage_lag"), false);
});

test("a committed investor shows committed and flags a stage lag while the deal is still under contract", () => {
  const lag = build({ offers: [deal({}, { investors: [{ contactId: "b1", name: "Ray", status: "committed", addedAt: D(1) }] })] });
  assert.equal(lag.cards[0].deal.investors[0].state, "committed");
  assert.equal(lag.actions.find((a) => a.kind === "stage_lag")?.ops[0].key, "advance");
  const ok = build({ offers: [deal({}, { stage: "buyer_found", investors: [{ contactId: "b1", name: "Ray", status: "committed" }] })] });
  assert.equal(laneOf(ok, "o1"), "buyer_found");
  assert.equal(kinds(ok).includes("stage_lag"), false);
});

test("a deal with nobody on it for two days asks for buyers", () => {
  const r = build({ offers: [deal()] });
  assert.ok(r.actions.some((a) => a.kind === "deal_no_buyers" && a.ops[0].key === "match_investors"));
});

test("a deal blasted three days ago with no opens is flagged; one open clears it", () => {
  const cold = build({ offers: [deal()], events: [{ type: "blast_sent", contactId: "b1", address: "12 Elm St", at: D(3) }] });
  assert.ok(kinds(cold).includes("blast_no_opens"));
  assert.equal(kinds(cold).includes("deal_no_buyers"), false, "a blast counts as somebody being on it");
  const warm = build({ offers: [deal()], events: [
    { type: "blast_sent", contactId: "b1", address: "12 Elm St", at: D(3) },
    { type: "dataroom_viewed", contactId: "b1", offerId: "o1", at: D(1) },
  ] });
  assert.equal(kinds(warm).includes("blast_no_opens"), false);
});

test("buyers who looked but aren't committing four days after the last wave put the deal on Today; a soft commit clears it", () => {
  const events = [
    { type: "blast_sent", contactId: "b1", address: "12 Elm St", at: D(5) },
    { type: "dataroom_viewed", contactId: "b1", offerId: "o1", at: D(4) },
  ];
  const stalled = build({ offers: [deal()], events });
  const row = stalled.actions.find((a) => a.kind === "deal_interest_stalled");
  assert.ok(row, kinds(stalled).join(", "));
  assert.equal(row.detail, "1 opened the package · last wave 5d ago");
  assert.equal(row.ops[0].key, "match_investors");
  const lastWave = build({ offers: [deal({}, { blasts: [{ at: D(2), via: "app", wave: 2 }] })], events });
  assert.equal(kinds(lastWave).includes("deal_interest_stalled"), false, "the clock runs from the newest wave");
  const soft = build({ offers: [deal({}, { investors: [{ contactId: "b1", name: "Ray", status: "soft_commit" }] })], events });
  assert.equal(kinds(soft).includes("deal_interest_stalled"), false);
});

test("a deal a day under contract with no buyer package is on Today; one with a package isn't; a caller that didn't look never guesses", () => {
  const bare = build({ offers: [deal()], dealRooms: [] });
  const row = bare.actions.find((a) => a.kind === "deal_no_dataroom");
  assert.ok(row, kinds(bare).join(", "));
  assert.equal(row.ops[0].key, "build_dataroom");
  assert.equal(kinds(build({ offers: [deal()], dealRooms: ["o1"] })).includes("deal_no_dataroom"), false);
  assert.equal(kinds(build({ offers: [deal()] })).includes("deal_no_dataroom"), false);
});

test("closed and fell-through deals leave the board but are counted", () => {
  const r = build({ offers: [deal({ id: "c" }, { stage: "closed" }), deal({ id: "f" }, { stage: "fell_through" })] });
  assert.equal(laneOf(r, "c"), "closed");
  assert.equal(laneOf(r, "f"), "dead");
  assert.equal(r.counts.hidden.closed, 1);
  assert.equal(r.counts.hidden.dead, 1);
});

/* ---------- drafts and hand-offs ---------- */

test("a counter draft with a failed band exception is a now action carrying the ceiling and the overshoot", () => {
  const r = build({ offers: [offer({ status: "countered", counter: { amount: 320000 } })],
    drafts: [draft({ intent: "counter", counterAmount: 320000, exception: { passed: false, theirAmount: 320000, ceiling: 292000, basis: "the 70% rule at a $10k assignment" } })] });
  const a = r.actions.find((x) => x.kind === "draft_waiting");
  assert.equal(a.severity, "now");
  assert.equal(a.title, "Counter $320,000 is $28,000 over the $292,000 ceiling");
  assert.ok(r.cards[0].chips.some((c) => c.label === "over by $28,000"));
  assert.deepEqual(r.cards[0].draftIds, ["d1"]);
});

test("their yes after we passed is a now row that says so", () => {
  const r = build({ offers: [offer({ status: "we_passed", cashAmount: 261000 })],
    drafts: [draft({ intent: "question", contactName: "Dana Agent", yesAfterPass: { offerId: "o1", address: "12 Elm St, Renton, WA", amount: 261000 } })] });
  const a = r.actions.find((x) => x.kind === "draft_waiting");
  assert.equal(a.severity, "now");
  assert.equal(a.title, "They said yes after we passed: Dana Agent on 12 Elm St");
  assert.match(a.detail, /took our \$261,000/);
});

test("a counter draft inside the band still waits on a person but is not urgent", () => {
  const r = build({ offers: [offer({ status: "countered" })],
    drafts: [draft({ intent: "question", exception: { passed: true, theirAmount: 280000, ceiling: 292000 } })] });
  assert.equal(r.actions.find((x) => x.kind === "draft_waiting").severity, "soon");
  assert.ok(r.cards[0].chips.some((c) => c.label === "in band"));
});

test("a never-auto intent parked as a draft is now even without a band verdict", () => {
  const r = build({ offers: [offer()], drafts: [draft({ intent: "wants_call" })] });
  assert.equal(r.actions[0].severity, "now");
});

test("a pending ask-only action on an open draft is a now hand-off", () => {
  const r = build({ offers: [offer({ status: "countered" })],
    drafts: [draft({ actions: [{ id: "x1", type: "revise_offer_to_counter", mode: "ask", status: "pending" }, { id: "x2", type: "add_tags", mode: "ask", status: "pending" }] })] });
  const h = r.actions.filter((a) => a.kind === "handoff");
  assert.equal(h.length, 1, "only ask-only types are hand-offs");
  assert.equal(h[0].actionId, "x1");
  assert.equal(h[0].severity, "now");
  assert.equal(h[0].title, "Re-issue the offer at their number");
});

test("a scheduled draft is only an fyi", () => {
  const r = build({ offers: [offer()], drafts: [draft({ status: "scheduled", sendAt: D(0) })] });
  assert.equal(r.actions[0].kind, "draft_scheduled");
  assert.equal(r.actions[0].severity, "fyi");
});

test("dismissed, sent and superseded drafts produce nothing", () => {
  const r = build({ offers: [offer()], drafts: ["dismissed", "sent", "superseded", "handled"].map((status, i) => draft({ id: `d${i}`, status, intent: "counter" })) });
  assert.equal(r.actions.length, 0);
  assert.deepEqual(r.cards[0].draftIds, []);
});

test("a draft attaches by contact and address, and stays unattached when the agent has two open offers elsewhere", () => {
  const byContact = new Map([["a1", [offer({ id: "x", address: "1 Oak St, Kent, WA" }), offer({ id: "y", address: "2 Fir Ln, Kent, WA" })]]]);
  assert.equal(draftOfferId(draft({ propertyAddress: "2 Fir Ln" }), byContact), "y");
  assert.equal(draftOfferId(draft({ propertyAddress: "" }), byContact), null);
  assert.equal(draftOfferId(draft({ outbound: { offerId: "z" } }), byContact), "z");
  const one = new Map([["a1", [offer({ id: "x" })]]]);
  assert.equal(draftOfferId(draft({ propertyAddress: "" }), one), "x");
});

test("an unattached draft is still in the queue", () => {
  const r = build({ offers: [], drafts: [draft({ intent: "counter" })] });
  assert.equal(r.actions.length, 1);
  assert.equal(r.actions[0].offerId, null);
});

/* ---------- jobs ---------- */

test("a running underwrite job with no offer row is an underwriting card; a done job is not", () => {
  const r = build({ jobs: [
    { id: "j1", status: "running", phase: "comps", contactId: "a9", contactName: "Lee", address: "9 Oak Ave", startedAt: D(0) },
    { id: "j2", status: "done", offerId: "o1", contactId: "a1", startedAt: D(0) },
  ] });
  assert.equal(r.cards.length, 1);
  assert.equal(r.cards[0].lane, "underwriting");
  assert.equal(r.cards[0].address, "9 Oak Ave");
  assert.equal(r.counts.lanes.underwriting, 1);
});

test("an underwrite that failed in the last hour is an fyi; an older one is forgotten", () => {
  const r = build({ jobs: [
    { id: "j1", status: "error", error: "Apify quota", address: "9 Oak Ave", finishedAt: new Date(NOW - 600000).toISOString() },
    { id: "j2", status: "error", error: "old", address: "1 Fir", finishedAt: D(2) },
  ] });
  assert.equal(r.actions.length, 1);
  assert.match(r.actions[0].detail, /Apify/);
});

/* ---------- shape ---------- */

test("events at the read limit set eventsTruncated", () => {
  const events = Array.from({ length: 5 }, (_, i) => ({ type: "text_summary", contactId: `c${i}`, at: D(1) }));
  assert.equal(build({ events, eventsLimit: 5 }).counts.eventsTruncated, true);
  assert.equal(build({ events, eventsLimit: 50 }).counts.eventsTruncated, false);
});

test("buildPipeline with empty inputs returns every lane with zero and no actions", () => {
  const r = buildPipeline({});
  assert.ok(r.lanes.length >= 10);
  assert.ok(r.lanes.every((l) => l.count === 0 && l.cardIds.length === 0));
  assert.deepEqual(r.actions, []);
  assert.deepEqual(r.counts.actions, { now: 0, soon: 0, fyi: 0, byGroup: { yours: 0, machine: 0, stuck: 0 } });
});

test("actions come now first, and lanes carry their card ids", () => {
  const r = build({
    offers: [deal({ id: "dl" }, { closingDate: ymd(-1) }), offer({ id: "ex", expiresAt: D(1) })],
  });
  assert.equal(r.actions[0].severity, "now");
  assert.deepEqual(r.lanes.find((l) => l.key === "under_contract").cardIds, ["dl"]);
});

test("days until a date counts today as zero", () => {
  assert.equal(daysUntilYmd(ymd(0), NOW), 0);
  assert.equal(daysUntilYmd(ymd(5), NOW), 5);
  assert.equal(daysUntilYmd(ymd(-3), NOW), -3);
  assert.equal(daysUntilYmd("", NOW), null);
});

/* ---------- cold agents ---------- */

test("a cold agent who never answered is counted for Reports and is not on Today; a reply or an offer clears it", () => {
  const DAY = 86400000, now = Date.parse("2026-09-20T17:00:00Z"), ago = (d) => new Date(now - d * DAY).toISOString();
  const config = normalizeConversationAi({ enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { outreach_nudge: { enabled: true, steps: [2, 5] } } } } } });
  const opened = (c) => ({ contactId: c, type: "outreach_sent", at: ago(12), address: "9 Cold Creek Rd", data: { contactName: "Sam" } });
  const rung = (c, step, d) => ({ contactId: c, type: "follow_up_sent", at: ago(d), data: { kind: "outreach_nudge", step } });
  const r = buildPipeline({ offers: [], drafts: [], now, config, events: [
    opened("cold"), rung("cold", 2, 10), rung("cold", 5, 7),
    opened("replied"), rung("replied", 2, 10), { contactId: "replied", type: "text_summary", at: ago(6) },
    opened("pending"),                                            // no rungs sent yet: day 5 is still DUE, so the ladder is not over
  ], contactNames: { cold: "Sam Okafor" } });
  assert.equal(r.counts.coldNoReply, 1, "only the one whose ladder ran out with nothing back");
  assert.equal(r.actions.length, 0, "there is nothing for a person to do about a cold agent");
  assert.equal(ACTION_KINDS.some((k) => k.key === "outreach_no_reply"), false);
  assert.equal(r.cards.length, 0, "no card for a contact with no property");
  // an offer on anything of theirs moves them off the cold list
  const withOffer = buildPipeline({ offers: [{ id: "o1", contactId: "cold", address: "1 Any St", status: "sent", createdAt: ago(1) }], drafts: [], now, config, events: [opened("cold"), rung("cold", 2, 10), rung("cold", 5, 7)] });
  assert.equal(withOffer.counts.coldNoReply, 0);
  // ladder off: nothing to say
  const off = buildPipeline({ offers: [], drafts: [], now, config: normalizeConversationAi({}), events: [opened("cold"), rung("cold", 2, 10), rung("cold", 5, 7)] });
  assert.equal(off.counts.coldNoReply, 0);
});

test("a pending send_offer on a realm-yes reply is one click from a person", () => {
  const o = offer({ id: "o1", contactId: "c1", status: "sent" });
  const d = draft({ id: "d1", contactId: "c1", status: "draft", intent: "realm_yes",
    actions: [{ id: "a1", type: "add_tags", status: "done" }, { id: "a2", type: "send_offer", mode: "ask", status: "pending" }] });
  const r = build({ offers: [o], drafts: [d] });
  const h = r.actions.find((a) => a.kind === "handoff");
  assert.ok(h, "a handoff row exists");
  assert.equal(h.actionId, "a2");
  assert.equal(h.title, "Send the formal offer (the documents)");
  // in auto mode it is the machine's, not the queue's
  const auto = build({ offers: [o], drafts: [{ ...d, actions: [{ id: "a2", type: "send_offer", mode: "auto", status: "pending" }] }] });
  assert.equal(auto.actions.filter((a) => a.kind === "handoff").length, 0);
});

test("a hot offer sits in the Hot lane on the board; the mirror's laneFor still answers with its status lane", async () => {
  const { buildPipeline, laneFor } = await import("./pipeline.js");
  const ts = new Date(Date.now() - 86400000).toISOString();
  const o = { id: "h1", locationId: "L", contactId: "c1", address: "1 Hot St, Tacoma, WA", cashAmount: 400000, status: "countered", statusAt: ts, createdAt: ts, hot: { at: ts, by: "operator", note: "presenting tonight" } };
  const out = buildPipeline({ offers: [o], drafts: [], events: [], jobs: [], config: {}, contactNames: {}, now: Date.now() });
  const card = out.cards.find((c) => c.id === "h1");
  assert.equal(card.lane, "hot");
  assert.equal(card.under, "countered");
  assert.equal(out.counts.lanes.hot, 1);
  assert.equal(laneFor(o).lane, "countered");
});

/* ---------- promises: the row says what the machine would do ---------- */

const H = (n) => new Date(NOW - n * 3600000).toISOString();
const owed = (over = {}, data = {}) => ({
  type: "promise_owed", contactId: "a1", at: H(5), address: "12 Elm St, Renton, WA",
  data: { what: "number", text: "I'll run it by underwriting and get back to you with a number.", draftId: "d0", ...data }, ...over,
});
const promiseRow = (r) => r.actions.find((a) => a.kind === "promise_owed");

test("an owed-a-number row offers Send the number when the offer is priced", () => {
  const r = build({ offers: [offer({ status: "new", sends: [] })], events: [owed()] });
  const row = promiseRow(r);
  assert.equal(row.move, "send_number");
  assert.equal(row.offerId, "o1");
  assert.deepEqual(row.ops.map((o) => o.key), ["float_take", "float_realm", "dismiss_promise"]);
});

test("a promise we ended with a question to them is not on Today", () => {
  const r = build({ events: [owed({}, { text: "Fair enough. Is the seller showing any flexibility on price at this point?" })] });
  assert.equal(promiseRow(r), undefined);
  assert.equal(r.counts.actions.now, 0);
});

test("a held underwrite their numbers would clear offers Re-run, and one nobody can clear offers Open and fix", () => {
  const heldOffer = offer({ id: "h1", status: "draft", cashAmount: null, sends: [], autoUnderwrite: { held: ["only 1 priced comps — the price proxy needs 6"] } });
  const rerun = promiseRow(build({ offers: [heldOffer], events: [owed()], heldTriageByOffer: { h1: { action: "rerun", needs: ["value"], reason: "run it on their numbers" } } }));
  assert.deepEqual(rerun.ops.map((o) => o.key), ["rerun_held", "open_editor", "dismiss_promise"]);
  const yours = promiseRow(build({ offers: [heldOffer], events: [owed()] }));
  assert.equal(yours.move, "yours");
  assert.deepEqual(yours.ops.map((o) => o.key), ["open_editor", "dismiss_promise"]);
  assert.match(yours.detail, /only 1 priced comps/);
});

test("an owed answer we have since given is not on Today", () => {
  const sent = draft({ id: "d9", status: "sent", inbound: "what about referrals?", reply: "We pay a referral at closing.", createdAt: H(2), sentAt: H(2) });
  const r = build({ events: [owed({}, { what: "answer", text: "Let me check with my partner and get back to you." })], sentDrafts: [sent] });
  assert.equal(promiseRow(r), undefined);
});

/* ---------- rows that say why, and offer the fix ---------- */

test("a priced offer that couldn't float says why", () => {
  const o = offer({ status: "new", sends: [], autoUnderwrite: { jobId: "j1", held: [] }, proactive: { skipped: { kind: "realm_check", reason: "our offer there has already gone out", at: D(0) } } });
  const row = build({ offers: [o] }).actions.find((a) => a.kind === "offer_ready");
  assert.ok(row, "still a row");
  assert.match(row.detail, /didn't float: our offer there has already gone out/);
});

test("a failed underwrite can be retried from Today", () => {
  const job = { id: "j9", contactId: "a1", status: "error", address: "12 Elm St, Renton, WA", error: "stopped early — the comps provider timed out", finishedAt: new Date(NOW - 600000).toISOString() };
  const row = build({ jobs: [job] }).actions.find((a) => a.kind === "underwrite_failed");
  assert.deepEqual(row.ops.map((o) => o.key), ["retry_underwrite"]);
  const withDraft = build({ jobs: [{ ...job, offerId: "o7" }] }).actions.find((a) => a.kind === "underwrite_failed");
  assert.deepEqual(withDraft.ops.map((o) => o.key), ["retry_underwrite", "open_editor"]);
  const nowhere = build({ jobs: [{ ...job, address: "", contactId: null }] }).actions.find((a) => a.kind === "underwrite_failed");
  assert.deepEqual(nowhere.ops, [], "nothing to retry without a contact");
});

test("an owed answer nobody has given shows the question they asked, with a box to answer it", () => {
  const asked = draft({ id: "d0", status: "sent", inbound: "Hi Matt. What's your inspection window on these?", reply: "Let me run that by my partner and get back to you.", createdAt: H(9), sentAt: H(9) });
  const r = build({ events: [owed({ address: "" }, { what: "answer", text: asked.reply, draftId: "d0" })], sentDrafts: [asked] });
  const row = promiseRow(r);
  assert.equal(row.question, "What's your inspection window on these?");
  assert.deepEqual(row.ops.map((o) => o.key), ["answer", "dismiss_promise"]);
  assert.equal(row.draftId, null, "not a draft row: the draft it came from is long sent");
  assert.equal(row.fromDraftId, "d0");
});

/* ---------- three groups: your call, the machine is on it, stuck ---------- */

const groupsOf = (r) => Object.fromEntries(r.actions.map((a) => [a.kind + (a.move ? `:${a.move}` : ""), a.group]));
const DRIVING = normalizeConversationAi({ enabled: true, driver: { promises: { enabled: true } }, parties: { agent: { followUp: { enabled: true, ladders: { offer_nudge: { enabled: true, steps: [3, 7, 14] } } } } } });

test("a scheduled text is the machine's, with when", () => {
  const sendAt = new Date(NOW + 5 * 60000).toISOString();
  const r = build({ offers: [offer()], drafts: [draft({ status: "scheduled", sendAt })] });
  const row = r.actions.find((a) => a.kind === "draft_scheduled");
  assert.equal(row.group, "machine");
  assert.equal(row.next.at, sendAt);
  assert.match(row.next.what, /sends itself/);
});

test("a draft waiting on you, a hand-off and a closing are your call", () => {
  const r = build({ offers: [offer({ status: "accepted", deal: { stage: "under_contract", closingDate: ymd(2), investors: [{ contactId: "b1", status: "evaluating" }] } })],
    drafts: [draft({ intent: "counter", actions: [{ id: "a1", type: "promote_to_deal", mode: "ask", status: "pending" }] })] });
  const g = groupsOf(r);
  assert.equal(g.draft_waiting, "yours");
  assert.equal(g.handoff, "yours");
  assert.equal(g.closing_soon, "yours");
});

test("a float that was skipped is stuck, with why; one nobody tried yet is your call", () => {
  const ready = offer({ status: "new", sends: [], autoUnderwrite: { jobId: "j1", held: [] } });
  assert.equal(build({ offers: [ready] }).actions.find((a) => a.kind === "offer_ready").group, "yours");
  const row = build({ offers: [{ ...ready, proactive: { skipped: { kind: "realm_check", reason: "our offer there has already gone out", at: D(0) } } }] }).actions.find((a) => a.kind === "offer_ready");
  assert.equal(row.group, "stuck");
  assert.match(row.why, /already gone out/);
});

test("a held underwrite, a failed one and a ladder that ran out are stuck", () => {
  const heldOffer = offer({ id: "h1", status: "draft", cashAmount: null, sends: [], autoUnderwrite: { held: ["the photo scan flagged a possible foundation or structural problem"] } });
  const job = { id: "j9", contactId: "a1", status: "error", address: "9 Oak St", error: "stopped early", finishedAt: new Date(NOW - 600000).toISOString() };
  const quiet = offer({ id: "o2", address: "44 Pine St, Kent, WA", statusAt: D(40), createdAt: D(41), sends: [{ ts: D(40) }] });
  const noLadder = normalizeConversationAi({ enabled: true });
  const g = groupsOf(build({ config: noLadder, offers: [heldOffer, quiet], jobs: [job] }));
  assert.equal(g.gone_quiet, "stuck");
  assert.equal(g.underwrite_held, "stuck");
  assert.equal(g.underwrite_failed, "stuck");
});

test("an owed number: yours when the driver is off, the machine's when it is on, stuck when nobody's numbers clear the hold", () => {
  const ready = offer({ status: "new", sends: [] });
  assert.equal(promiseRow(build({ offers: [ready], events: [owed()] })).group, "yours");
  const driven = promiseRow(build({ config: DRIVING, offers: [ready], events: [owed()] }));
  assert.equal(driven.group, "machine");
  assert.match(driven.next.what, /sends the number/);
  assert.deepEqual(driven.ops.map((o) => o.key), ["float_take", "float_realm", "stop_drive", "dismiss_promise"], "you can still do it yourself, or stop it");
  const heldOffer = offer({ id: "h1", status: "draft", cashAmount: null, sends: [], autoUnderwrite: { held: ["the photo scan flagged a possible foundation or structural problem"] } });
  assert.equal(promiseRow(build({ config: DRIVING, offers: [heldOffer], events: [owed()], heldTriageByOffer: { h1: { action: "yours", reason: "structural" } } })).group, "stuck");
  const waiting = promiseRow(build({ config: DRIVING, offers: [heldOffer], events: [owed()], heldTriageByOffer: { h1: { action: "wait", reason: "asked 1d ago, waiting on them" } } }));
  assert.equal(waiting.group, "machine");
  assert.match(waiting.next.what, /waiting on them/);
});

test("a thread you stopped is your call again, and offers Resume", () => {
  const ready = offer({ status: "new", sends: [] });
  const stop = { type: "drive_stopped", contactId: "a1", at: H(1), data: { reason: "calling her" } };
  const row = promiseRow(build({ config: DRIVING, offers: [ready], events: [owed(), stop] }));
  assert.equal(row.group, "yours");
  assert.ok(row.ops.some((o) => o.key === "resume_drive"));
  assert.equal(row.ops.some((o) => o.key === "stop_drive"), false);
  const resumed = promiseRow(build({ config: DRIVING, offers: [ready], events: [owed(), stop, { type: "drive_resumed", contactId: "a1", at: H(0.5) }] }));
  assert.equal(resumed.group, "machine");
});

test("a promise row whose pause has ended goes back to the machine", () => {
  const ready = offer({ status: "new", sends: [] });
  const pause = { type: "drive_stopped", contactId: "a1", at: H(30), data: { until: H(2) } };
  assert.equal(promiseRow(build({ config: DRIVING, offers: [ready], events: [owed(), pause] })).group, "machine");
  const running = { ...pause, data: { until: new Date(NOW + 86400000).toISOString() } };
  const row = promiseRow(build({ config: DRIVING, offers: [ready], events: [owed(), running] }));
  assert.equal(row.group, "yours");
  assert.match(row.detail, /paused until/);
});

test("the counts say how many are yours, the machine's and stuck", () => {
  const sendAt = new Date(NOW + 5 * 60000).toISOString();
  const r = build({ offers: [offer()], drafts: [draft({ id: "d1" }), draft({ id: "d2", status: "scheduled", sendAt })] });
  assert.deepEqual(r.counts.actions.byGroup, { yours: 1, machine: 1, stuck: 0 });
});

/* ---------- timers: what the machine does about a row, and when ---------- */

const { timerMoves } = await import("./pipeline.js");
const TIMED = normalizeConversationAi({ enabled: true, driver: { timers: { enabled: true, floatAfterHours: 4, goneQuietDays: 14 } } });

test("a priced offer nobody floated is floated four hours on, but not one whose offer already went out", () => {
  const fresh = offer({ status: "new", sends: [], createdAt: H(2), autoUnderwrite: { jobId: "j1", held: [], finishedAt: H(2) } });
  const r1 = build({ config: TIMED, offers: [fresh] });
  const m1 = timerMoves(r1.actions, { config: TIMED, offers: [fresh], now: NOW });
  assert.equal(m1[0].move, "float");
  assert.equal(m1[0].due, false);
  assert.equal(m1[0].dueAt, new Date(Date.parse(H(2)) + 4 * 3600000).toISOString());
  assert.match(r1.actions.find((a) => a.kind === "offer_ready").next.what, /floats the number/);
  const old = { ...fresh, createdAt: H(6), autoUnderwrite: { ...fresh.autoUnderwrite, finishedAt: H(6) } };
  assert.equal(timerMoves(build({ config: TIMED, offers: [old] }).actions, { config: TIMED, offers: [old], now: NOW })[0].due, true);
  const paper = { ...old, proactive: { skipped: { kind: "realm_check", reason: "our offer there has already gone out", at: H(5) } } };
  assert.deepEqual(timerMoves(build({ config: TIMED, offers: [paper] }).actions, { config: TIMED, offers: [paper], now: NOW }), [], "stuck is stuck: a second float would undercut the paper");
});

test("an offer gone quiet is marked no response, and a failed underwrite is retried once only when the failure was the network's", () => {
  const noLadder = normalizeConversationAi({ enabled: true, driver: { timers: { enabled: true } } });
  const quiet = offer({ id: "o2", statusAt: D(40), createdAt: D(41), sends: [{ ts: D(40) }] });
  const timeout = { id: "j9", contactId: "a1", status: "error", address: "9 Oak St, Kent, WA", error: "stopped early — the comps provider timed out", finishedAt: new Date(NOW - 600000).toISOString() };
  const noAddress = { id: "j8", contactId: "a1", status: "error", address: "", error: "no property address in the message", finishedAt: new Date(NOW - 600000).toISOString() };
  const r = build({ config: noLadder, offers: [quiet], jobs: [timeout, noAddress] });
  const moves = timerMoves(r.actions, { config: noLadder, offers: [quiet], now: NOW });
  assert.deepEqual(moves.map((m) => [m.kind, m.move, m.due]).sort(), [["gone_quiet", "mark_no_response", true], ["underwrite_failed", "retry_underwrite", true]]);
});

test("an underwrite that failed because the AI scan was cut short sat on Today instead of getting its one retry", () => {
  const cfg = normalizeConversationAi({ enabled: true, driver: { timers: { enabled: true } } });
  const cut = { id: "j7", contactId: "a1", status: "error", address: "9 Oak St, Kent, WA", error: "AI scan output truncated — try again", finishedAt: new Date(NOW - 600000).toISOString() };
  const moves = timerMoves(build({ config: cfg, jobs: [cut] }).actions, { config: cfg, now: NOW });
  assert.deepEqual(moves.map((m) => [m.kind, m.move, m.due]), [["underwrite_failed", "retry_underwrite", true]]);
});

test("with the timers off there are no moves, and rows say nothing about next", () => {
  const old = offer({ status: "new", sends: [], createdAt: H(6), autoUnderwrite: { jobId: "j1", held: [], finishedAt: H(6) } });
  const r = build({ offers: [old] });
  assert.deepEqual(timerMoves(r.actions, { config: CFG, offers: [old], now: NOW }), []);
  assert.equal(r.actions.find((a) => a.kind === "offer_ready").next, undefined);
});

/* ---------- a hot offer the agent went quiet on ---------- */

test("a price agreed, two pushes and nothing back is stuck, and the next move is a call", () => {
  const HOT = normalizeConversationAi({ enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { hot_push: { enabled: true } } } } } });
  const hot = offer({ status: "countered", statusAt: D(9), realm: { answer: "yes", ts: D(9) }, hot: { at: D(9), by: "conversation", signal: "writing_up" },
    followUps: [{ kind: "hot_push", step: 1, at: D(8) }, { kind: "hot_push", step: 3, at: D(6) }] });
  const row = build({ config: HOT, offers: [hot] }).actions.find((a) => a.kind === "hot_stalled");
  assert.ok(row, "there is a row");
  assert.equal(row.group, "stuck");
  assert.equal(row.severity, "now");
  assert.match(row.title, /price agreed.*2 pushes.*nothing back/i);
  assert.match(row.why, /call/);
  assert.ok(row.ops.some((o) => o.key === "open_contact"));
  // They answered after the second push: the machine has it again.
  const answered = build({ config: HOT, offers: [hot], events: [{ type: "text_summary", contactId: "a1", at: D(5) }] });
  assert.equal(answered.actions.some((a) => a.kind === "hot_stalled"), false);
  // One push is not two.
  const once = build({ config: HOT, offers: [{ ...hot, followUps: hot.followUps.slice(0, 1) }] });
  assert.equal(once.actions.some((a) => a.kind === "hot_stalled"), false);
});

// Matt, 2026-10-04: keep checking in, don't hand it to me. A ladder that
// repeats is still the machine's, with its next date.
test("a hot push that repeats weekly keeps its stalled offer with the machine, with the next check-in", () => {
  const WEEKLY = normalizeConversationAi({ enabled: true, parties: { agent: { followUp: { enabled: true, ladders: { hot_push: { enabled: true, repeatEvery: 7 } } } } } });
  const hot = offer({ status: "countered", statusAt: D(9), realm: { answer: "yes", ts: D(9) }, hot: { at: D(9), by: "conversation", signal: "writing_up" },
    followUps: [{ kind: "hot_push", step: 1, at: D(8) }, { kind: "hot_push", step: 3, at: D(6) }] });
  const row = build({ config: WEEKLY, offers: [hot] }).actions.find((a) => a.kind === "hot_stalled");
  assert.ok(row);
  assert.equal(row.group, "machine");
  assert.equal(row.severity, "fyi");
  assert.match(row.why, /every 7 days/);
  assert.equal(Date.parse(row.next.at), Date.parse(D(6)) + 7 * 86400000);
});

/* ---------- before you sign is gone (2026-10-21) ---------- */

// Matt doesn't work from a before-you-sign checklist: no row, so no Desk
// line and no GHL ping, for a yes, a write-up or the paper to sign.
test("an offer about to be signed gets no before-you-sign row, so nothing pings Matt about it", () => {
  const yes = offer({ status: "sent", realm: { answer: "yes", ts: D(1) } });
  const writing = { ...yes, hot: { at: D(0), by: "conversation", signal: "writing_up" } };
  const held = offer({ status: "draft", cashAmount: 0, autoUnderwrite: { held: ["ready for your comps — the app made the draft, you price it"], draftOnly: true },
    paperAt: { at: D(0), kind: "sent_to_sign" } });
  for (const o of [yes, writing, held]) assert.equal(build({ offers: [o] }).actions.some((a) => a.kind === "pre_contract"), false);
  assert.equal(ACTION_KINDS.some((k) => k.key === "pre_contract"), false);
});

/* ---------- a price the investor band agreed ---------- */

test("a price the machine agreed with a buyer is your call to follow up: the dataroom still shows the old one", () => {
  const dealOffer = (inv = {}) => offer({ status: "accepted", deal: { stage: "under_contract", contractPrice: 400000, assignmentFee: 25000, closingDate: ymd(30),
    investors: [{ contactId: "b1", name: "Alex", status: "evaluating", agreedPrice: { amount: 415000, at: D(1), via: "investor_band" }, ...inv }],
    investorBand: { at: D(1), contactId: "b1", amount: 415000, asking: 425000 } } });
  const row = build({ offers: [dealOffer()] }).actions.find((a) => a.kind === "investor_price_agreed");
  assert.ok(row);
  assert.equal(row.group, "yours");
  assert.match(row.title, /agreed \$415,000 with Alex/i);
  assert.match(row.detail, /dataroom still says \$425,000/);
  assert.ok(row.ops.some((o) => o.key === "open_deals"));
  assert.equal(build({ offers: [dealOffer({ status: "committed" })] }).actions.some((a) => a.kind === "investor_price_agreed"), false, "once they're committed it is the deal's business");
  assert.equal(build({ offers: [dealOffer({ status: "passed" })] }).actions.some((a) => a.kind === "investor_price_agreed"), false);
});

test("an owed number is named after the agent, from their offer or their thread", () => {
  const now = Date.parse("2026-09-20T17:00:00Z");
  const owed = (contactId) => ({ contactId, type: "promise_owed", at: "2026-09-20T13:00:00Z", address: "12 Elm St, Renton, WA", data: { what: "number", text: "I'll get back to you with a number." } });
  const offers = [{ id: "o1", contactId: "c1", contactName: "Dana Whitfield", address: "12 Elm St, Renton, WA", cashAmount: 410000, status: "new", createdAt: "2026-09-20T12:00:00Z", sends: [] }];
  const sentDrafts = [{ id: "d0", contactId: "c2", contactName: "Sara Kim", status: "sent", inbound: "Any word?", reply: "I'll get back to you with a number.", createdAt: "2026-09-20T09:00:00Z" }];
  const r = buildPipeline({ offers, events: [owed("c1"), owed("c2"), owed("c3")], sentDrafts, now });
  const row = (c) => r.actions.find((a) => a.kind === "promise_owed" && a.contactId === c);
  assert.equal(row("c1").contactName, "Dana Whitfield");
  assert.match(row("c1").title, /^Dana Whitfield: we owe them a number/);
  assert.equal(row("c2").contactName, "Sara Kim");
  assert.match(row("c3").title, /^An agent:/);
});

// 13041 SE 208th St (2026-09-25): five rows on one house, five cards, and the
// July one sat in the hot lane.
test("the board shows one card per house — the current offer — and moves a draft on an older row to it", () => {
  const r = build({
    offers: [
      offer({ id: "july", status: "countered", createdAt: D(60), sends: [{ ts: D(60) }], hot: { at: D(1), by: "conversation" } }),
      offer({ id: "aug", status: "passed", createdAt: D(50), sends: [{ ts: D(50) }] }),
    ],
    drafts: [draft({ outbound: { offerId: "july" } })],
  });
  assert.deepEqual(r.cards.map((c) => c.offerId || c.id), ["aug"]);
  assert.equal(r.counts.hidden.superseded, 1);
});

// Matt, 2026-09-29: every buyer text invites them to a walkthrough window,
// so a deal under contract without one is the first thing Today asks about.
test("a deal under contract with no walkthrough window asks for one, then says who's coming once it's near", () => {
  const none = build({ offers: [deal()] });
  const row = none.actions.find((a) => a.kind === "showing_no_window");
  assert.equal(row?.ops[0].key, "ask_agent_window");
  const asked = build({ offers: [deal({}, { showing: { agentAsk: { status: "asked", at: D(2) } } })] });
  assert.match(asked.actions.find((a) => a.kind === "showing_no_window")?.title || "", /asked the agent for a walkthrough window 2d ago/);
  const soon = build({ offers: [deal({}, { showing: {
    windows: [{ start: new Date(NOW + 20 * 3600000).toISOString(), end: new Date(NOW + 22 * 3600000).toISOString() }],
    access: { mode: "agent" }, rsvps: [{ contactId: "b1", name: "Ray", status: "coming" }, { contactId: "b2", status: "interested" }],
  } })] });
  assert.equal(kinds(soon).includes("showing_no_window"), false);
  const s = soon.actions.find((a) => a.kind === "showing_soon");
  assert.equal(s?.detail, "1 coming · 1 interested, no time yet");
  assert.equal(soon.cards[0].deal.showing.coming, 1);
});

// 9311 12th Pl SE, 2026-10-05: a buyer coming at noon to an owner-occupied
// house with no access on the deal sat under "The machine is on it".
test("a walkthrough near with someone coming and no way in is yours to set; with access it stays the machine's", () => {
  const near = { windows: [{ start: new Date(NOW + 20 * 3600000).toISOString(), end: new Date(NOW + 22 * 3600000).toISOString() }],
    rsvps: [{ contactId: "b1", name: "Jerry", status: "coming" }] };
  const none = build({ offers: [deal({}, { showing: { ...near, access: { occupancy: "owner_occupied", method: "", note: "" } } })] }).actions.find((a) => a.kind === "showing_soon");
  assert.equal(none?.section, "decide");
  assert.match(none.detail, /access not set/);
  const set = build({ offers: [deal({}, { showing: { ...near, access: { mode: "agent" } } })] }).actions.find((a) => a.kind === "showing_soon");
  assert.equal(set?.section, undefined, "the Desk's own rule: the machine's");
  // Nobody coming: nothing to let anyone into yet.
  const empty = build({ offers: [deal({}, { showing: { windows: near.windows, access: {} } })] }).actions.find((a) => a.kind === "showing_soon");
  assert.equal(empty?.section, undefined);
});

// Matt, 2026-09-29: the closing checklist nags from Today, once per deal,
// only when the thing to chase first is late or about to be.
test("a deal's most urgent closing item shows on Today when it's overdue or due in two days, never on a closed deal", () => {
  // Under contract 4 days ago: the P&S (contract +0) and escrow (+1) are late.
  const late = build({ offers: [deal()] });
  const rows = late.actions.filter((a) => a.kind === "closing_task_due");
  assert.equal(rows.length, 1);
  assert.match(rows[0].title, /Purchase & sale signed by both sides, 4d overdue/);
  assert.equal(rows[0].severity, "now");
  assert.equal(rows[0].taskId, "psa_signed");
  assert.deepEqual(rows[0].ops.map((o) => o.key), ["tick_task", "open_deals"]);
  assert.equal(late.cards[0].deal.checklist.next.id, "psa_signed");
  // Everything in the gate done or far off: nothing to nag about.
  const items = ["psa_signed", "open_escrow", "earnest_money", "prelim_title", "walkthrough"].map((id) => ({ id, done: true }));
  const calm = build({ offers: [deal({}, { inspectionDate: ymd(10), checklist: { items: [
    ...items.map((i) => ({ ...i, gate: "under_contract", label: i.id })),
    { id: "inspection", gate: "under_contract", label: "Inspection", owner: "us", rule: { from: "inspection", days: 0 } },
  ] } })] });
  assert.equal(kinds(calm).includes("closing_task_due"), false);
  assert.equal(kinds(build({ offers: [deal({}, { stage: "closed" })] })).includes("closing_task_due"), false);
});

// 2026-11: an inspection period ran out with no notice. The deal's one
// checklist row was an overdue "PSA signed", so the inspection never showed.
test("inspection due tomorrow gets its own row even when PSA-signed is overdue", () => {
  const r = build({ offers: [deal({}, { inspectionDate: ymd(1) })] });
  const insp = r.actions.find((a) => a.kind === "inspection_deadline");
  assert.ok(insp, kinds(r).join(","));
  assert.equal(insp.title, "Extend, re-trade or cancel 12 Elm St by Sep 9");
  assert.equal(insp.severity, "now");
  assert.equal(insp.detail, "inspection ends tomorrow · no committed buyer yet");
  assert.equal(insp.taskId, "inspection");
  assert.deepEqual(insp.ops.map((o) => o.key), ["tick_task", "open_deals"]);
  // The overdue paperwork still has its own row.
  assert.equal(r.actions.find((a) => a.kind === "closing_task_due")?.taskId, "psa_signed");
  // A committed buyer changes the question, not whether it's asked.
  const sold = build({ offers: [deal({}, { stage: "buyer_found", inspectionDate: ymd(3), investors: [{ contactId: "b1", name: "Wren", status: "committed" }] })] });
  const s = sold.actions.find((a) => a.kind === "inspection_deadline");
  assert.equal(s.severity, "soon");
  assert.equal(s.detail, "inspection ends in 3 days · a buyer is committed");
  // Four days out, already done, or a closed deal: nothing to decide yet.
  assert.equal(kinds(build({ offers: [deal({}, { inspectionDate: ymd(4) })] })).includes("inspection_deadline"), false);
  const ticked = { items: [{ id: "inspection", gate: "under_contract", label: "Inspection", owner: "us", rule: { from: "inspection", days: 0 }, done: true }] };
  assert.equal(kinds(build({ offers: [deal({}, { inspectionDate: ymd(1), checklist: ticked })] })).includes("inspection_deadline"), false);
  assert.equal(kinds(build({ offers: [deal({}, { stage: "closed", inspectionDate: ymd(1) })] })).includes("inspection_deadline"), false);
  // Ended yesterday and nobody said what happened: still the question.
  const lapsed = build({ offers: [deal({}, { inspectionDate: ymd(-1) })] }).actions.find((a) => a.kind === "inspection_deadline");
  assert.equal(lapsed.title, "Extend, re-trade or cancel 12 Elm St: inspection ended Sep 7");
  assert.equal(lapsed.severity, "now");
});

test("an inspection that is the next thing to chase is one row, not two", () => {
  const items = ["psa_signed", "open_escrow", "earnest_money", "prelim_title", "walkthrough"].map((id) => ({ id, gate: "under_contract", label: id, done: true }));
  const checklist = { items: [...items, { id: "inspection", gate: "under_contract", label: "Inspection / feasibility done or waived", owner: "us", rule: { from: "inspection", days: 0 } }] };
  const r = build({ offers: [deal({}, { inspectionDate: ymd(2), checklist })] });
  assert.deepEqual(kinds(r).filter((k) => k === "inspection_deadline" || k === "closing_task_due"), ["inspection_deadline"]);
});

// 2026-12-05 audit (F1): a land deal sat 16 days past its inspection date,
// the inspection item open and no closing date, and nothing asked about it:
// the inspection row stopped two days after the date, and the closing row
// needs a closing date.
test("a live deal past its inspection date keeps asking for a decision", () => {
  const r = build({ offers: [deal({}, { inspectionDate: ymd(-16) })] });
  const insp = r.actions.find((a) => a.kind === "inspection_deadline");
  assert.ok(insp, kinds(r).join(","));
  assert.equal(insp.severity, "now");
  assert.equal(insp.detail, "inspection date passed 16 days ago: extension on paper, or fell through? · no committed buyer yet");
  assert.deepEqual(insp.ops.map((o) => o.key), ["tick_task", "open_deals"]);
  // The title is the one it had the day after the date, so a ping already
  // claimed for it is never sent again.
  const dayAfter = build({ offers: [deal({}, { inspectionDate: ymd(-16) })], now: NOW - 15 * 86400000 }).actions.find((a) => a.kind === "inspection_deadline");
  assert.equal(insp.title, "Extend, re-trade or cancel 12 Elm St: inspection ended Aug 23");
  assert.equal(dayAfter.title, insp.title);
  // Until the inspection item is ticked, or the deal moves on or ends.
  const ticked = { items: [{ id: "inspection", gate: "under_contract", label: "Inspection", owner: "us", rule: { from: "inspection", days: 0 }, done: true }] };
  assert.equal(kinds(build({ offers: [deal({}, { inspectionDate: ymd(-16), checklist: ticked })] })).includes("inspection_deadline"), false);
  for (const stage of ["buyer_found", "assigned", "closed", "fell_through"]) {
    assert.equal(kinds(build({ offers: [deal({}, { stage, inspectionDate: ymd(-16) })] })).includes("inspection_deadline"), false, stage);
  }
});

test("a live deal with no closing date asks for one", () => {
  const r = build({ offers: [deal()] });
  const a = r.actions.find((x) => x.kind === "closing_date_missing");
  assert.ok(a, kinds(r).join(","));
  assert.equal(a.title, "12 Elm St, Renton, WA has no closing date");
  assert.equal(a.detail, "under contract · set it from the signed paper on the deal's Terms & paperwork");
  assert.equal(a.severity, "soon");
  assert.deepEqual(a.ops.map((o) => o.key), ["open_deals"]);
  assert.ok(kinds(build({ offers: [deal({}, { stage: "assigned" })] })).includes("closing_date_missing"));
  // A date on it, a deal that's over, or a short sale (its closing waits on
  // the lienholder's approval): nothing to ask.
  assert.equal(kinds(build({ offers: [deal({}, { closingDate: ymd(20) })] })).includes("closing_date_missing"), false);
  for (const stage of ["closed", "fell_through"]) {
    assert.equal(kinds(build({ offers: [deal({}, { stage })] })).includes("closing_date_missing"), false, stage);
  }
  assert.equal(kinds(build({ offers: [deal({}, { datesFrom: { inspection: "psa_short_sale", closing: "", earnest: "" } })] })).includes("closing_date_missing"), false);
  // Shown, never sent: it isn't one of the rows that ping Matt or go to GHL.
  assert.deepEqual(urgentReasons([a]), []);
});

/* ---------- underwrites that never ran (2026-09-29) ---------- */

test("an address that left the underwrite queue is on Today until the house is priced", () => {
  const dropped = { type: "underwrite_dropped", contactId: "c9", at: new Date(NOW - 3600000).toISOString(), address: "3 C St, Kent, WA",
    data: { reason: "waited more than 3 days past the daily cap" } };
  const p = buildPipeline({ events: [dropped], contactNames: { c9: "Dana" }, now: NOW });
  const row = p.actions.find((a) => a.kind === "underwrite_dropped");
  assert.ok(row, "a row, not a console line");
  assert.equal(row.group, "stuck");
  assert.match(row.title, /Never underwrote 3 C St/);
  assert.deepEqual(row.ops.map((o) => o.key), ["rerun_held"]);
  const priced = { id: "o9", contactId: "c9", address: "3 C St, Kent, WA", cashAmount: 250000, status: "new", createdAt: new Date(NOW - 60000).toISOString() };
  assert.equal(buildPipeline({ offers: [priced], events: [dropped], now: NOW }).actions.some((a) => a.kind === "underwrite_dropped"), false);
  assert.equal(buildPipeline({ events: [dropped], now: NOW + 8 * 86400000 }).actions.some((a) => a.kind === "underwrite_dropped"), false, "a week on, it goes");
});

// 2026-10-04: five hand-made offers priced 40–69 days ago sat on the Desk.
test("a hand-made offer nobody sent is a decision for a week, then history", () => {
  const fresh = build({ offers: [offer({ status: "new", sends: [], statusAt: D(3), createdAt: D(3) })] });
  assert.ok(fresh.actions.some((a) => a.kind === "offer_ready"));
  const old = build({ offers: [offer({ status: "new", sends: [], statusAt: D(45), createdAt: D(45) })] });
  assert.equal(old.actions.some((a) => a.kind === "offer_ready"), false);
});

/* ---------- a number we promised, still owed past the day (2026-10-14) ---------- */

// Fifteen threads read on 2026-10-14: "I'll get back to you today with a
// number", and nothing followed. The Today row fell off after 72 hours, and
// the agents who were cooperating heard nothing.
const made = (hoursAgo, over = {}, data = {}) => ({
  type: "promise_made", contactId: "a1", at: H(hoursAgo), address: "12 Elm St, Renton, WA",
  data: { what: "number", text: "Good to know. I'll run it by underwriting today and get back to you with where we'd land.", draftId: `d${hoursAgo}`, ...data }, ...over,
});
const owedRow = (r) => r.actions.find((a) => a.kind === "number_owed");

test("a number we promised today still shows as owed two days later", () => {
  const r = build({ events: [made(48)], contactNames: { a1: "Pat Agent" } });
  const row = owedRow(r);
  assert.ok(row, "an Owed row");
  assert.equal(row.title, "Owed: a number to Pat on 12 Elm St");
  assert.equal(row.group, "yours");
  assert.equal(row.severity, "now");
  assert.match(row.detail, /promised Sep 6/);
  assert.ok(row.ops.some((o) => o.key === "dismiss_promise"), "it can be dismissed, with why");
});

test("a number we promised a week ago is still owed: the row doesn't expire after three days", () => {
  const r = build({ events: [made(24 * 7), made(24 * 5, {}, { text: "Still on it, I'll have a number back to you today." })], contactNames: { a1: "Pat Agent" } });
  const row = owedRow(r);
  assert.ok(row);
  assert.match(row.detail, /promised Sep 1, again Sep 3/);
});

test("a promise not a day old isn't owed yet, and one that asked them a question isn't owed at all", () => {
  assert.equal(owedRow(build({ events: [made(6)] })), undefined);
  assert.equal(owedRow(build({ events: [made(48, {}, { asksThem: true })] })), undefined);
});

test("the owed row clears once we send a number", () => {
  const sent = draft({ id: "d9", status: "sent", inbound: "Any word?", reply: "Ran it. We'd be at 265k as-is, 14-day close.", createdAt: H(20), sentAt: H(20) });
  assert.equal(owedRow(build({ events: [made(48)], sentDrafts: [sent] })), undefined);
  // Their own number said back while we promise again keeps nothing.
  const echo = draft({ id: "d8", status: "sent", inbound: "Seller wants 480k", reply: "Got it, 480k. Let me run that and get back to you with a number tomorrow.", createdAt: H(20), sentAt: H(20) });
  assert.ok(owedRow(build({ events: [made(48)], sentDrafts: [echo] })));
});

test("the owed row clears when the offer goes out, we float it, we pass, or it's settled", () => {
  const sentOffer = offer({ status: "sent", sends: [{ ts: H(10), channels: ["sms"] }] });
  assert.equal(owedRow(build({ events: [made(48)], offers: [sentOffer] })), undefined, "the written offer went");
  const floated = offer({ status: "new", sends: [], proactive: { realmCheckAt: H(10) } });
  assert.equal(owedRow(build({ events: [made(48)], offers: [floated] })), undefined, "the number was floated");
  const pass = draft({ id: "d7", status: "sent", reply: "We're passing on 12 Elm St, it's lighter than what we go after. Send me the next one.", outbound: { kind: "kind_pass", address: "12 Elm St, Renton, WA" }, createdAt: H(10), sentAt: H(10) });
  assert.equal(owedRow(build({ events: [made(48)], sentDrafts: [pass] })), undefined, "we told them we're out");
  assert.equal(owedRow(build({ events: [made(48), { type: "promise_kept", contactId: "a1", at: H(1), data: { by: "dismissed" } }] })), undefined, "dismissed");
});

test("a house the nightly sweep closed out quietly is still owed, until the agent hears it", () => {
  const retired = offer({ status: "we_passed", statusAt: H(10), sends: [], cashAmount: null, retired: { at: H(10), by: "held-sweep", reason: "held 15 days and nothing since" } });
  assert.ok(owedRow(build({ events: [made(24 * 16)], offers: [retired] })));
  const yours = offer({ status: "we_passed", statusAt: H(10), sends: [], cashAmount: null });
  assert.equal(owedRow(build({ events: [made(24 * 16)], offers: [yours] })), undefined, "a pass a person made");
});

test("an owed row inside the first three days stands aside for the promise row already there", () => {
  const r = build({ events: [made(30), owed({ at: H(26) })] });
  assert.ok(promiseRow(r));
  assert.equal(owedRow(r), undefined);
});

/* ---------- a call we promised (2026-10-15) ---------- */

test("a call we promised is a Call row at the top of the day; a walk-through time is an owed row", () => {
  const callMade = { type: "promise_made", contactId: "a1", at: D(2), address: "12 Elm St, Renton, WA", data: { what: "call", text: "I'll give you a call tomorrow.", draftId: "s1" } };
  const r = build({ offers: [offer()], events: [callMade] });
  const row = r.actions.find((a) => a.kind === "call_owed");
  assert.ok(row, "the call row");
  assert.equal(row.section, "call");
  assert.equal(row.title, "Owed: a call to Sarah on 12 Elm St");
  assert.ok(row.score > 105, "ahead of a missed call");
  assert.match(row.call.opener, /calling like I said I would/);
  assert.ok(!r.actions.some((a) => a.kind === "promise_owed" || (a.kind === "number_owed" && a.what !== "tour")), "not a 'we owe them an answer' row");
  const tourMade = { ...callMade, data: { what: "tour", text: "I'll get you a time to walk it.", draftId: "s2" } };
  const t = build({ offers: [offer()], events: [tourMade] }).actions.find((a) => a.kind === "number_owed");
  assert.equal(t.title, "Owed: a time to walk it to Sarah on 12 Elm St");
});

// The 2026-11-09 audit: a call booked for 8am was never made, and nothing
// read the booking's time. A booking nobody called on is a call we owe.
test("a booked call nobody made is a call we owe, at the top of the day's calls and urgent for GHL", async () => {
  const { ghlCallKind } = await import("./desk.js");
  const booking = { type: "call_booked", contactId: "a1", at: D(1), party: "agent", address: "12 Elm St, Renton, WA",
    data: { startTime: new Date(NOW - 5 * 3600000).toISOString(), durationMin: 15, label: "Tue 8:00am" } };
  const r = build({ offers: [offer()], events: [booking] });
  const row = r.actions.find((a) => a.kind === "call_owed");
  assert.ok(row, "a call_owed row");
  assert.equal(row.section, "call");
  assert.equal(row.why, "booked call missed");
  assert.match(row.title, /^Owed: the call booked with Sarah/);
  assert.ok(row.score > 105, "ahead of a missed call");
  assert.equal(row.call.why, "booked call missed");
  assert.equal(row.offerId, "o1", "the house it was booked about");
  assert.equal(ghlCallKind(row), "urgent");
  const rang = { type: "call_attempt", contactId: "a1", at: new Date(NOW - 4.8 * 3600000).toISOString(), data: { outcome: "voicemail", direction: "outbound" } };
  assert.equal(build({ offers: [offer()], events: [booking, rang] }).actions.find((a) => a.kind === "call_owed"), undefined, "we rang: nothing owed");
  // A promised call and a missed booking for one person: one row.
  const callMade = { type: "promise_made", contactId: "a1", at: D(2), address: "12 Elm St, Renton, WA", data: { what: "call", text: "I'll give you a call tomorrow." } };
  assert.equal(build({ offers: [offer()], events: [callMade, booking] }).actions.filter((a) => a.kind === "call_owed").length, 1);
});

// Price once (2026-10-15, shared/number-stance.js listedFit): a listed house
// too far under the seller's number got a polite no-fit and no number. Not a
// pass: it is Matt's to price by hand.
test("a listed house too far under the seller to text is a row for you, not a pass, until the number moves", async () => {
  const { urgentReasons } = await import("./desk.js");
  const noFit = { at: D(1), theirs: 600000, source: "seller", ratio: 0.683, ours: 410000 };
  const o = offer({ status: "new", sends: [], cashAmount: 410000, autoUnderwrite: { passed: true }, noFit, createdAt: D(2) });
  const r = build({ offers: [o] });
  const a = r.actions.find((x) => x.kind === "no_fit");
  assert.ok(a, "a row");
  assert.match(a.title, /ours is 68% of the seller's 600K/);
  assert.deepEqual(a.ops.map((x) => x.key), ["open_editor", "float_realm", "mark_we_passed"]);
  assert.equal(kinds(r).includes("offer_ready"), false, "one row, not two");
  assert.equal(urgentReasons([a]).length, 1, "on Today");
  assert.ok(ACTION_KINDS.some((k) => k.key === "no_fit"));
  // Re-priced by hand, floated anyway, or closed: gone.
  assert.equal(kinds(build({ offers: [{ ...o, revisions: [{ ts: D(0), from: 410000, to: 470000 }] }] })).includes("no_fit"), false);
  assert.equal(kinds(build({ offers: [{ ...o, proactive: { realmCheckAt: D(0) } }] })).includes("no_fit"), false);
  assert.equal(kinds(build({ offers: [{ ...o, status: "we_passed", statusAt: D(0) }] })).includes("no_fit"), false);
});

test("an agreed number you haven't approved is a row for you: approve it before we ask for the write-up", async () => {
  const { urgentReasons } = await import("./desk.js");
  const o = offer({ status: "sent", cashAmount: 410000, autoUnderwrite: { passed: true }, realm: { answer: "yes", ts: D(0) } });
  const a = build({ offers: [o] }).actions.find((x) => x.kind === "approve_number");
  assert.ok(a, "a row");
  assert.equal(a.amount, 410000);
  assert.match(a.title, /they agreed at \$410,000 — approve it before we ask for the write-up/);
  assert.deepEqual(a.ops.map((x) => [x.key, x.label]), [["approve_number", "Approve 410K"], ["open_editor", "Open"]]);
  assert.equal(urgentReasons([a]).length, 1, "on Today");
  assert.equal(kinds(build({ offers: [{ ...o, approved: { amount: 410000, at: D(0), by: "today" } }] })).includes("approve_number"), false, "approved");
  assert.equal(kinds(build({ offers: [{ ...o, autoUnderwrite: null }] })).includes("approve_number"), false, "a hand-made number is yours already");
  assert.equal(kinds(build({ offers: [{ ...o, realm: null }] })).includes("approve_number"), false, "nothing agreed");
});

// 2026-10-16: a number texted in an ordinary reply carries only floatSentAt.
// It is not "priced, nothing has gone out", and no timer floats it again.
test("a number we texted in a reply is not a priced-not-floated row, and the timer never floats it twice", async () => {
  const { timerMoves } = await import("./pipeline.js");
  const TIMED = normalizeConversationAi({ enabled: true, driver: { timers: { enabled: true } } });
  const ai = offer({ status: "new", sends: [], floatSentAt: D(2), autoUnderwrite: { jobId: "j1", passed: true } });
  const r = build({ config: TIMED, offers: [ai] });
  assert.equal(kinds(r).includes("offer_ready"), false);
  assert.equal(timerMoves(r.actions, { config: TIMED, now: NOW }).length, 0);
  assert.equal(kinds(build({ offers: [offer({ status: "new", sends: [], floatSentAt: D(2) })] })).includes("offer_ready"), false, "made by hand too");
});

// 2026-11-09: Matt gave the agent a number himself, and the timer floated the
// machine's priced row on the same house a few days later.
test("a machine-priced row for someone you texted or talked to this week says so, and nothing floats it", () => {
  const ready = offer({ status: "new", sends: [], autoUnderwrite: { jobId: "j1", held: [] } });
  const texted = { type: "hand_reply", contactId: "a1", at: D(4), data: { via: "ghl" } };
  const row = build({ offers: [ready], events: [texted] }).actions.find((a) => a.kind === "offer_ready");
  assert.equal(row.why, "you texted them yourself or talked this week");
  assert.equal(row.group, "stuck");
  assert.equal(build({ offers: [ready], events: [{ ...texted, at: D(9) }] }).actions.find((a) => a.kind === "offer_ready").why, "", "over a week ago");
  assert.equal(build({ offers: [ready], events: [{ ...texted, contactId: "a9" }] }).actions.find((a) => a.kind === "offer_ready").why, "", "someone else");
  const missed = { type: "call_summary", contactId: "a1", at: D(2), data: { missed: true } };
  assert.equal(build({ offers: [ready], events: [missed] }).actions.find((a) => a.kind === "offer_ready").why, "", "a call nobody picked up");
});
