import test from "node:test";
import assert from "node:assert/strict";
import { buildFlow, FLOW_STAGES, machineDid } from "./flow.js";

const NOW = Date.parse("2026-09-10T20:00:00Z");
const D = 86400000;
const at = (h) => new Date(NOW - h * 3600000).toISOString();
const win = { windowStartMs: NOW - 7 * D, windowEndMs: NOW + 1, now: NOW };

test("every stage is present in river order, two rows", () => {
  const r = buildFlow({ ...win });
  assert.equal(r.stages.length, 13);
  assert.deepEqual(r.stages.slice(2, 5).map((s) => s.key), ["replied", "talked", "underwritten"]);
  assert.deepEqual(r.stages.map((s) => s.key), FLOW_STAGES.map((s) => s.key));
  assert.ok(r.stages.every((s) => s.count === 0));
});

test("the machine's share reads off the event's source and flags", () => {
  assert.equal(machineDid({ type: "outreach_sent", source: "conversation", data: { auto: true } }), true);
  assert.equal(machineDid({ type: "outreach_sent", source: "conversation", data: { auto: false } }), false);
  assert.equal(machineDid({ type: "offer_sent", source: "conversation", data: { by: "underwrite" } }), true);
  assert.equal(machineDid({ type: "offer_sent", source: "offer", data: {} }), false);
  assert.equal(machineDid({ type: "follow_up_sent", source: "conversation", data: {} }), true);
  assert.equal(machineDid({ type: "deal_promoted", source: "deal", data: {} }), false);
});

test("a week of the machine at work counts each stage once and splits machine from person", () => {
  const events = [
    { id: "e1", contactId: "a1", type: "import", at: at(100), source: "import", data: { trigger: "daily" } },
    { id: "e2", contactId: "a2", type: "import", at: at(99), source: "import", data: {} },
    { id: "e3", contactId: "a1", type: "outreach_sent", at: at(90), source: "conversation", data: { auto: true, contactName: "Priya" }, address: "1 Fixer Ave" },
    { id: "e4", contactId: "a2", type: "outreach_sent", at: at(89), source: "conversation", data: { auto: false } },
    { id: "e5", contactId: "a1", type: "text_summary", at: at(80), source: "conversation", data: { summary: "has a fixer on Holly" } },
    { id: "e6", contactId: "a1", type: "call_summary", at: at(70), source: "call", data: { summary: "seller would take 425" } },   // same contact: still one reply
    { id: "e7", contactId: "a1", type: "offer_sent", at: at(60), source: "conversation", data: { by: "underwrite", channels: ["sms"] }, offerId: "o1", address: "4410 S Holly St" },
    { id: "e8", contactId: "a1", type: "offer_countered", at: at(50), source: "conversation", data: { amount: 425000 }, offerId: "o1" },
    { id: "e9", contactId: "a1", type: "deal_promoted", at: at(40), source: "deal", offerId: "o1", address: "4410 S Holly St" },
    { id: "e10", contactId: "i1", type: "blast_sent", at: at(30), source: "blast", offerId: "o1", data: { auto: true, label: "dispo-holly" } },
    { id: "e11", contactId: "i2", type: "blast_sent", at: at(30), source: "blast", offerId: "o1", data: { auto: true, label: "dispo-holly" } },
    { id: "e12", contactId: "i1", type: "dataroom_viewed", at: at(20), source: "dataroom", offerId: "o1", data: { viewCount: 1 } },
    { id: "e13", contactId: "i1", type: "dataroom_viewed", at: at(19), source: "dataroom", offerId: "o1", data: { viewCount: 2 } },
    { id: "e14", contactId: "i1", type: "investor_committed", at: at(10), source: "deal", offerId: "o1" },
    { id: "e15", contactId: "a1", type: "deal_stage", at: at(5), source: "deal", offerId: "o1", data: { stage: "assigned" } },
    { id: "e16", contactId: "a1", type: "tag_added", at: at(5), source: "conversation", data: { tag: "tier-1" } },   // not in the feed
    { id: "old", contactId: "a9", type: "outreach_sent", at: new Date(NOW - 20 * D).toISOString(), source: "conversation", data: { auto: true } },
  ];
  const offers = [
    { id: "o1", contactId: "a1", contactName: "Priya", address: "4410 S Holly St", status: "accepted", createdAt: at(65), autoUnderwrite: { finishedAt: at(64), dryRun: false }, cashAmount: 412000,
      // The float went (floatSentAt): Floated counts the send, not the queue stamp (2026-11-09).
      floatSentAt: at(63), realm: { answer: "yes", at: at(55) }, statusHistory: [{ status: "sent", ts: at(60) }, { status: "countered", ts: at(50) }], counter: { amount: 425000, at: at(50) }, deal: { stage: "assigned" } },
    { id: "o2", contactId: "a3", address: "9 Held St", status: "draft", createdAt: at(30), autoUnderwrite: { finishedAt: at(30), held: true, holdReasons: ["comps"] } },
  ];
  const drafts = [
    { id: "d1", contactId: "a1", contactName: "Priya", status: "sent", autoSent: true, sentAt: at(79) },
    { id: "d2", contactId: "a2", status: "sent", autoSent: false, sentAt: at(78) },
    { id: "d3", contactId: "a2", status: "draft" },
  ];
  const r = buildFlow({ ...win, offers, events, drafts, jobs: [{ status: "running" }] });
  const s = Object.fromEntries(r.stages.map((x) => [x.key, x]));
  assert.deepEqual([s.found.count, s.found.machine, s.found.person], [2, 1, 1]);
  assert.deepEqual([s.first_text.count, s.first_text.machine, s.first_text.person], [2, 1, 1], "the 20-day-old one is outside the window");
  assert.equal(s.replied.count, 1, "one contact replied twice, counted once");
  assert.equal(s.replied.machine, 1, "the bot answered that reply on its own");
  assert.equal(s.underwritten.count, 2);
  assert.equal(s.underwritten.machine, 2);
  assert.match(s.underwritten.sub, /1 clear · 1 held · 1 running now/);
  assert.deepEqual([s.offered.count, s.offered.machine], [1, 1]);
  assert.equal(s.floated.count, 1);
  assert.equal(s.floated.sub, "1 said the number works");
  assert.equal(s.countered.count, 1);
  assert.equal(s.contract.count, 1);
  assert.equal(s.blasted.count, 1, "one deal blasted");
  assert.equal(s.blasted.sub, "2 buyers");
  assert.equal(s.opened.count, 1, "one buyer opened, twice");
  assert.equal(s.buyer.count, 1);
  assert.equal(s.closed.count, 1);
  // conversion is within a row: replied of first_text, blasted has none (row start)
  assert.equal(s.replied.conversion, 50);
  assert.equal(s.blasted.conversion, null);
  assert.equal(s.found.conversion, null);
  // the feed: newest first, no tag noise, names and details attached
  assert.equal(r.feed[0].type, "deal_stage");
  assert.equal(r.feed[0].detail, "assigned");
  assert.ok(!r.feed.some((f) => f.type === "tag_added"));
  const call = r.feed.find((f) => f.type === "call_summary");
  assert.equal(call.detail, "seller would take 425");
  assert.equal(call.contactName, "Priya");
  assert.equal(r.feed.find((f) => f.type === "offer_sent").machine, true);
  assert.equal(r.feed.find((f) => f.type === "offer_sent").detail, "sms · after a clean underwrite");
  assert.equal(r.feed.find((f) => f.type === "blast_sent").side, "dispo");
  assert.ok(!r.feed.some((f) => f.id === "old"));
  // totals carry the drafts' machine share
  assert.deepEqual(r.totals.messages, { autoSent: 1, personSent: 1, handTexts: 0 });
});

test("the outreach autopilot's finds and first texts are the machine's; so are replies and counters it answered", () => {
  const events = [
    { id: "i1", contactId: "v1", type: "import", at: at(10), source: "import", data: { action: "created", batchId: "b-auto", batchName: "Autopilot · King, WA" } },
    { id: "w1", contactId: "v1", type: "outreach_enrolled", at: at(10), source: "import", data: { kind: "first", workflowId: "wf", batchId: "b-auto" } },
    { id: "i2", contactId: "h1", type: "import", at: at(9), source: "import", data: { action: "created", batchId: "b-hand", batchName: "Tacoma pull" } },
    { id: "w2", contactId: "h1", type: "outreach_enrolled", at: at(9), source: "import", data: { kind: "first", workflowId: "wf", batchId: "b-hand" } },
    { id: "r1", contactId: "v1", type: "text_summary", at: at(8), source: "conversation", data: { inbound: "might have one" } },
    { id: "r2", contactId: "h1", type: "text_summary", at: at(8), source: "conversation", data: { inbound: "not right now" } },
  ];
  const drafts = [
    { id: "d1", contactId: "v1", status: "sent", autoSent: true, sentAt: at(7) },
    { id: "d2", contactId: "h1", status: "sent", autoSent: false, sentAt: at(7) },
  ];
  const offers = [
    { id: "o1", contactId: "v1", address: "1 A St", status: "countered", createdAt: at(20), statusHistory: [{ status: "countered", ts: at(6) }], counterBand: { acceptedAt: at(6) } },
    { id: "o2", contactId: "h1", address: "2 B St", status: "countered", createdAt: at(20), statusHistory: [{ status: "countered", ts: at(6) }] },
  ];
  const s = Object.fromEntries(buildFlow({ ...win, events, drafts, offers }).stages.map((x) => [x.key, x]));
  assert.deepEqual([s.found.machine, s.found.person], [1, 1]);
  assert.deepEqual([s.first_text.machine, s.first_text.person], [1, 1]);
  assert.deepEqual([s.replied.machine, s.replied.person], [1, 1]);
  assert.deepEqual([s.countered.machine, s.countered.person], [1, 1]);
});

/* ---------- the drill-down ---------- */

// One fixture, twelve stages, one question: does the popout list exactly what
// the tile counted? If these two ever disagree the feature is worse than
// useless — it teaches you to distrust the number.
const DRILL = (() => {
  const events = [
    { id: "e1", contactId: "a1", type: "import", at: at(100), source: "import", data: { trigger: "daily" } },
    { id: "e2", contactId: "a2", type: "import", at: at(99), source: "import", data: {} },
    { id: "e3", contactId: "a1", type: "outreach_sent", at: at(90), source: "conversation", data: { auto: true, contactName: "Priya" } },
    { id: "e5", contactId: "a1", type: "text_summary", at: at(80), source: "conversation", data: { summary: "has a fixer", inbound: "I have a fixer in Kent" } },
    { id: "e6", contactId: "a1", type: "call_summary", at: at(70), source: "call", data: { summary: "seller would take 425" } },
    { id: "e7", contactId: "a1", type: "offer_sent", at: at(60), source: "conversation", data: { by: "underwrite" }, offerId: "o1" },
    { id: "e9", contactId: "a1", type: "deal_promoted", at: at(40), source: "deal", offerId: "o1" },
    { id: "e10", contactId: "i1", type: "blast_sent", at: at(30), source: "blast", offerId: "o1", data: { auto: true } },
    { id: "e11", contactId: "i2", type: "blast_sent", at: at(29), source: "blast", offerId: "o1", data: { auto: true } },
    { id: "e12", contactId: "i1", type: "dataroom_viewed", at: at(20), source: "dataroom", offerId: "o1", data: { viewCount: 1 } },
    { id: "e14", contactId: "i1", type: "investor_committed", at: at(10), source: "deal", offerId: "o1" },
    { id: "e15", contactId: "a1", type: "deal_stage", at: at(5), source: "deal", offerId: "o1", data: { stage: "assigned" } },
  ];
  const offers = [
    { id: "o1", contactId: "a1", contactName: "Priya", address: "4410 S Holly St", status: "accepted", createdAt: at(65),
      autoUnderwrite: { finishedAt: at(64), dryRun: false }, cashAmount: 412000, floatSentAt: at(63),
      statusHistory: [{ status: "countered", ts: at(50) }], counter: { amount: 425000, at: at(50) }, deal: { stage: "assigned" } },
  ];
  return { events, offers };
})();

test("every stage's drill-down lists exactly what the tile counted", () => {
  for (const s of FLOW_STAGES) {
    const r = buildFlow({ ...win, ...DRILL, itemsFor: s.key });
    const tile = r.stages.find((x) => x.key === s.key);
    assert.equal(r.items.length, tile.count, `${s.key}: ${r.items.length} rows behind a count of ${tile.count}`);
    assert.equal(r.items.filter((i) => i.machine).length, tile.machine, `${s.key}: machine split disagrees`);
    assert.equal(r.items.filter((i) => !i.machine).length, tile.person, `${s.key}: person split disagrees`);
  }
});

test("asking for one stage collects nothing from the other eleven", () => {
  const r = buildFlow({ ...win, ...DRILL, itemsFor: "replied" });
  assert.equal(r.items.length, 1);
  assert.equal(r.items[0].type, "text_summary");
  // and the polled shape is untouched when nobody asked
  const plain = buildFlow({ ...win, ...DRILL });
  assert.deepEqual(plain.items, []);
  assert.equal(plain.itemsTotal, 0);
  assert.equal(plain.itemsTruncated, false);
});

test("an offer item carries the timestamp that qualified it, not when it was written", () => {
  const item = (key) => buildFlow({ ...win, ...DRILL, itemsFor: key }).items[0];
  assert.equal(item("underwritten").at, at(64), "the underwrite finished");
  assert.equal(item("underwritten").kind, "offer");
  assert.equal(item("underwritten").address, "4410 S Holly St");
  assert.equal(item("underwritten").cashAmount, 412000);
  assert.equal(item("floated").at, at(63), "the float went out");
  assert.equal(item("countered").at, at(50), "they came back");
});

test("blasted lists one row per deal, and the split is per deal too", () => {
  const r = buildFlow({ ...win, ...DRILL, itemsFor: "blasted" });
  assert.equal(r.items.length, 1, "two buyers, one house, one row");
  const tile = r.stages.find((s) => s.key === "blasted");
  assert.deepEqual([tile.count, tile.machine], [1, 1]);
  assert.equal(tile.sub, "2 buyers");
  // a hand-sent blast on a second house must NOT be coloured by the first
  const mixed = buildFlow({ ...win, offers: DRILL.offers, itemsFor: "blasted",
    events: [
      { id: "b1", contactId: "i1", type: "blast_sent", at: at(30), source: "blast", offerId: "o1", data: { auto: true } },
      { id: "b2", contactId: "i3", type: "blast_sent", at: at(28), source: "dispo", offerId: "o2", data: { auto: false } },
    ] });
  const mt = mixed.stages.find((s) => s.key === "blasted");
  assert.deepEqual([mt.count, mt.machine, mt.person], [2, 1, 1], "one auto blast must not mark the hand-sent one");
});

test("the drill-down caps at the newest rows and says it was capped", () => {
  const events = [0, 1, 2, 3, 4].map((i) => ({ id: `i${i}`, contactId: `c${i}`, type: "import", at: at(50 - i), source: "import", data: {} }));
  const r = buildFlow({ ...win, events, itemsFor: "found", itemsLimit: 2 });
  assert.equal(r.items.length, 2);
  assert.equal(r.itemsTotal, 5);
  assert.equal(r.itemsTruncated, true);
  assert.equal(r.items[0].at, at(46), "newest first, not the oldest two");
  assert.equal(r.stages.find((s) => s.key === "found").count, 5, "the tile still counts them all");
});

test("with no offer_sent events the send ledger on the offer counts as a person's send", () => {
  const offers = [{ id: "o1", contactId: "a1", address: "1 A St", status: "sent", createdAt: at(30), sends: [{ ts: at(20), channels: ["sms"] }] }];
  const s = Object.fromEntries(buildFlow({ ...win, offers }).stages.map((x) => [x.key, x]));
  assert.deepEqual([s.offered.count, s.offered.person], [1, 1]);
});

test("Offered counts documents that went out, not offers that merely exist", async () => {
  const { buildFlow } = await import("./flow.js");
  const now = Date.parse("2026-09-17T20:00:00Z"); const at = "2026-09-17T18:00:00.000Z";
  const events = [
    { type: "offer_sent", at, contactId: "c1", offerId: "o1", source: "offer", data: { phrase: "we offered $458,125", amount: 458125 } },          // written at creation
    { type: "offer_sent", at, contactId: "c2", offerId: "o2", source: "conversation", data: { by: "conversation", channels: ["sms"] } },           // the machine sent it
    { type: "offer_sent", at, contactId: "c3", offerId: "o3", source: "offer", data: { by: "operator", channels: ["sms", "email"] } },             // you sent it
  ];
  const offers = [
    { id: "o1", contactId: "c1", status: "new", createdAt: at, sends: [] },
    { id: "o4", contactId: "c4", status: "sent", createdAt: at, sends: [{ ts: at, channels: ["sms"], results: { sms: { ok: true } } }] },         // a send with no timeline row
  ];
  const out = buildFlow({ offers, events, drafts: [], jobs: [], now, windowStartMs: now - 86400000, windowEndMs: now });
  const offered = out.stages.find((s) => s.key === "offered");
  assert.equal(offered.count, 3);
  assert.equal(offered.machine, 1);
  assert.equal(offered.person, 2);
});

/* ---------- honest counts (2026-09-29) ---------- */

const stageOf = (flow, key) => flow.stages.find((s) => s.key === key);

test("an investor's reply is not an agent replying", () => {
  const f = buildFlow({ ...win, events: [
    { type: "text_summary", party: "investor", contactId: "inv1", at: at(2), data: { inbound: "send me more like this" } },
    { type: "text_summary", party: "agent", contactId: "ag1", at: at(3), data: { inbound: "might have one soon" } },
  ] });
  assert.equal(stageOf(f, "replied").count, 1);
});

test("a backfilled summary of our own text is not a reply", () => {
  const f = buildFlow({ ...win, events: [
    { type: "text_summary", party: "agent", contactId: "ag2", at: at(2), data: { inbound: "", summary: "Asked about the offer" } },
    { type: "call_summary", party: "agent", contactId: "ag3", at: at(3), data: {} },
  ] });
  assert.equal(stageOf(f, "replied").count, 1, "the call counts; our own nudge's summary does not");
});

test("opened is measured against buyers blasted and never passes one hundred", () => {
  const blasts = Array.from({ length: 4 }, (_, i) => ({ type: "blast_sent", contactId: `b${i}`, offerId: "deal1", at: at(10) }));
  const views = Array.from({ length: 3 }, (_, i) => ({ type: "dataroom_viewed", contactId: `b${i}`, offerId: "deal1", at: at(5) }));
  const f = buildFlow({ ...win, events: [...blasts, ...views] });
  assert.equal(stageOf(f, "blasted").count, 1, "one deal");
  assert.equal(stageOf(f, "opened").count, 3);
  assert.equal(stageOf(f, "opened").conversion, 75, "three of four buyers, not three of one deal");
});

/* ---------- 2026-10-02: tiles that read the way the work happens ---------- */

// Matt's 30-day Flow read Offered 56 → Floated 114 "100%", and Replied 306 of
// 389 found "79%". The float happens before the paper, so it now comes first
// and Offered's arrow is the share of floated numbers that are on paper; the
// Replied arrow is of the agents first-texted in the window, not every agent
// who said anything.
test("Floated comes before Offered and the arrow is the share of floats on paper", () => {
  const keys = FLOW_STAGES.map((s) => s.key);
  assert.ok(keys.indexOf("underwritten") < keys.indexOf("floated") && keys.indexOf("floated") < keys.indexOf("offered"));
  const ok = { sms: { ok: true } };
  const offers = [
    // Each float went (floatSentAt); a queue stamp alone isn't one (2026-11-09).
    { id: "f1", contactId: "c1", status: "sent", createdAt: at(50), floatSentAt: at(48), sends: [{ ts: at(20), results: ok }] },
    { id: "f2", contactId: "c2", status: "new", createdAt: at(50), floatSentAt: at(47), sends: [{ ts: at(20), results: { sms: { ok: false } } }] },
    { id: "f3", contactId: "c3", status: "passed", createdAt: at(50), floatSentAt: at(46) },
    { id: "f4", contactId: "c4", status: "new", createdAt: at(50), floatSentAt: at(45) },
    // Papered by hand, never floated: an Offered, not a float on paper.
    { id: "h1", contactId: "c5", status: "sent", createdAt: at(50), sends: [{ ts: at(10), results: ok }] },
  ];
  const s = Object.fromEntries(buildFlow({ ...win, offers }).stages.map((x) => [x.key, x]));
  assert.equal(s.floated.count, 4);
  assert.equal(s.offered.count, 2);
  assert.equal(s.offered.conversion, 25, "one of four floats is on paper");
  assert.equal(s.offered.sub, "1 of 4 floats on paper");
});

test("a fresh-listing check-in shows under First text without counting as one", () => {
  const events = [
    { id: "o1", contactId: "a1", type: "outreach_enrolled", at: at(30), source: "import", data: { kind: "first" } },
    { id: "p1", contactId: "k1", type: "agent_pulse_texted", at: at(20), source: "conversation", data: { reason: "fresh_listing", listingKey: "NWMLS:1" } },
    { id: "p2", contactId: "k2", type: "agent_pulse_texted", at: at(19), source: "conversation", data: { reason: "fresh_listing", listingKey: "NWMLS:2" } },
    { id: "p3", contactId: "k3", type: "agent_pulse_texted", at: at(18), source: "conversation", data: { reason: "general" } },
  ];
  const s = Object.fromEntries(buildFlow({ ...win, events }).stages.map((x) => [x.key, x]));
  assert.equal(s.first_text.count, 1);
  assert.equal(s.first_text.sub, "+2 known agents texted about a new listing");
});

test("the reply rate is of agents first-texted in the window", () => {
  const first = (c, h) => ({ id: `f-${c}`, contactId: c, type: "outreach_enrolled", at: at(h), source: "import", data: { kind: "first" } });
  const reply = (c, h) => ({ id: `r-${c}-${h}`, contactId: c, type: "text_summary", at: at(h), source: "conversation", data: { inbound: "maybe" } });
  const events = [
    first("a1", 100), first("a2", 100), first("a3", 100), first("a4", 100),
    reply("a1", 90),                       // answered our first text
    reply("old", 80), reply("older", 70),  // agents from months ago, still talking
  ];
  const s = Object.fromEntries(buildFlow({ ...win, events }).stages.map((x) => [x.key, x]));
  assert.equal(s.replied.count, 3, "every agent who answered anything");
  assert.equal(s.replied.conversion, 25, "one of the four we first texted");
  assert.equal(s.replied.sub, "1 of 4 first-texted agents replied · 3 useful");
});

/* ---------- Talked, and replies that say something (2026-10-15) ---------- */

// The funnel review: of every step on the line, a phone call best predicts a
// contract, and the Flow had no station for it.
const call = (c, h, data = {}, over = {}) => ({ id: `c-${c}-${h}`, contactId: c, type: "call_summary", at: at(h), source: "call", ref: `m-${c}-${h}`, data: { transcribed: true, ...data }, ...over });
const text = (c, h, data = {}) => ({ id: `t-${c}-${h}`, contactId: c, type: "text_summary", at: at(h), source: "conversation", data });

test("a real call puts an agent on Talked: 45 seconds, one you logged, or a full summary with no length; a short one doesn't", () => {
  const events = [
    call("long", 50, { durationSec: 45, summary: "talked through the house" }),
    call("short", 50, { durationSec: 44, summary: "quick hello" }),
    call("logged", 50, { summary: "called her from my phone, seller wants 400", transcribed: undefined }, { ref: null }),
    call("nolength", 50, { durationSec: 0, summary: "x".repeat(220) }),
    call("nolength-thin", 50, { durationSec: 0, summary: "hung up" }),
    call("rangout", 50, { durationSec: 0, summary: "(call, no transcript available)", transcribed: false }),
    call("long", 40, { durationSec: 300, summary: "again" }),
    call("buyer", 50, { durationSec: 200, summary: "a buyer" }, { party: "investor" }),
  ];
  const r = buildFlow({ ...win, events, itemsFor: "talked" });
  const s = Object.fromEntries(r.stages.map((x) => [x.key, x]));
  assert.equal(s.talked.count, 3, "long, logged and the full summary — each agent once");
  assert.deepEqual(r.items.map((i) => i.contactId).sort(), ["logged", "long", "nolength"]);
  assert.equal(s.talked.machine, 0, "a call is a person's");
});

test("Talked converts from Replied, and Underwritten is still measured against Replied", () => {
  const events = [text("a1", 60, { inbound: "I have one" }), text("a2", 60, { inbound: "maybe" }), text("a3", 60, { inbound: "send it" }), text("a4", 60, { inbound: "ok" }),
    call("a1", 50, { durationSec: 120, summary: "talked" })];
  const offers = [
    { id: "o1", contactId: "a1", address: "1 A St", status: "sent", createdAt: at(40), autoUnderwrite: { finishedAt: at(40) } },
    { id: "o2", contactId: "a2", address: "2 B St", status: "sent", createdAt: at(40), autoUnderwrite: { finishedAt: at(40) } },
  ];
  const s = Object.fromEntries(buildFlow({ ...win, events, offers }).stages.map((x) => [x.key, x]));
  assert.equal(s.replied.count, 4);
  assert.equal(s.talked.count, 1);
  assert.equal(s.talked.conversion, 25, "one of four who replied");
  assert.equal(s.underwritten.conversion, 50, "two underwrites over four replies, not over one call");
});

test("useful replies leave out an opt-out, small talk, a phone answering for them and 'stop texting me', and count a house they named", () => {
  const events = [
    text("good", 60, { inbound: "I have a fixer in Kent", intent: "has_property" }),
    text("optout", 60, { inbound: "remove me", intent: "opt_out" }),
    text("small", 60, { inbound: "thanks!", intent: "small_talk" }),
    text("auto", 60, { inbound: "I'm driving with Do Not Disturb turned on. I'll see your message when I get where I'm going.", intent: "question" }),
    text("angry", 60, { inbound: "stop texting me", intent: "question" }),
    text("named", 60, { inbound: "ok", intent: "other" }),
    { id: "h1", contactId: "named", type: "house_mentioned", at: at(55), source: "conversation", address: "9 Oak St", data: {} },
  ];
  const s = Object.fromEntries(buildFlow({ ...win, events }).stages.map((x) => [x.key, x]));
  assert.equal(s.replied.count, 6);
  assert.equal(s.replied.sub, "2 useful");
});

// 2026-10-08: 4 of 11 "Under contract" in two weeks were houses that went to
// someone else — a deal_promoted whose note said so — and a stage change back
// into under_contract wrote a second one for the same offer.
test("a house that went to someone else isn't counted as under contract", () => {
  const events = [
    { id: "p1", contactId: "a1", type: "deal_promoted", at: at(40), source: "deal", offerId: "o1", address: "1 A St", data: { stage: "under_contract" } },
    { id: "p2", contactId: "a2", type: "deal_promoted", at: at(39), source: "deal", address: "2 B St", data: { note: "no longer available" } },
    { id: "p3", contactId: "a3", type: "deal_promoted", at: at(38), source: "deal", address: "3 C St", data: { note: "Under contract with someone else" } },
    { id: "p4", contactId: "a4", type: "deal_promoted", at: at(37), source: "deal", address: "4 D St", data: { note: "not available, sold" } },
    { id: "p5", contactId: "a5", type: "deal_promoted", at: at(36), source: "deal", offerId: "o5", address: "5 E St" },
  ];
  // The offer itself says it's gone, whatever the event's note.
  const offers = [{ id: "o5", contactId: "a5", address: "5 E St", status: "unavailable", createdAt: at(60) }];
  const s = Object.fromEntries(buildFlow({ events, offers, ...win }).stages.map((x) => [x.key, x]));
  assert.equal(s.contract.count, 1);
});

test("a deal promoted twice counts once", () => {
  const events = [
    { id: "p1", contactId: "a1", type: "deal_promoted", at: at(40), source: "deal", offerId: "o1", address: "1 A St", data: { stage: "under_contract" } },
    { id: "p2", contactId: "a1", type: "deal_promoted", at: at(20), source: "deal", offerId: "o1", address: "1 A St", data: { stage: "under_contract" } },
    // No offer id: one per contact and house.
    { id: "p3", contactId: "a2", type: "deal_promoted", at: at(30), source: "deal", address: "2 B St, Kent, WA" },
    { id: "p4", contactId: "a2", type: "deal_promoted", at: at(10), source: "deal", address: "2 b st, kent, wa" },
  ];
  const r = buildFlow({ events, ...win, itemsFor: "contract" });
  const s = Object.fromEntries(r.stages.map((x) => [x.key, x]));
  assert.equal(s.contract.count, 2);
  assert.equal(r.items.length, 2);
});

/* ---------- counting what happened (2026-11-09) ---------- */

test("a float that was queued and never sent isn't counted as floated", () => {
  const offers = [
    // Queued, then superseded before it went: the agent never saw a number.
    { id: "q1", contactId: "c1", status: "new", createdAt: at(50), proactive: { realmCheckAt: at(48) } },
    { id: "q2", contactId: "c2", status: "new", createdAt: at(50), proactive: { takeCheckAt: at(47) } },
    // Went.
    { id: "s1", contactId: "c3", status: "new", createdAt: at(50), proactive: { realmCheckAt: at(46) }, floatSentAt: at(45) },
  ];
  const r = buildFlow({ ...win, offers, itemsFor: "floated" });
  assert.equal(stageOf(r, "floated").count, 1);
  assert.equal(r.items[0].at, at(45), "dated when it went, not when it was queued");
});

test("one offer sent twice counts once", () => {
  const sent = (id, h, by) => ({ id, contactId: "c1", type: "offer_sent", at: at(h), source: "conversation", offerId: "o1", data: { by, channels: ["sms"] } });
  const events = [sent("e1", 40, "after_float"), sent("e2", 20, "promise"),
    { id: "e3", contactId: "c2", type: "offer_sent", at: at(30), source: "offer", offerId: "o2", data: { by: "operator", channels: ["email"] } }];
  assert.equal(stageOf(buildFlow({ ...win, events }), "offered").count, 2);
});

test("a deal assigned then closed counts one close", () => {
  const events = [
    { id: "a1", contactId: "c1", type: "deal_stage", at: at(40), source: "deal", offerId: "o1", data: { stage: "assigned" } },
    { id: "a2", contactId: "c1", type: "deal_stage", at: at(20), source: "deal", offerId: "o1", data: { stage: "closed" } },
    { id: "b1", contactId: "i1", type: "investor_committed", at: at(30), source: "deal", offerId: "o1" },
    { id: "b2", contactId: "i1", type: "investor_committed", at: at(25), source: "deal", offerId: "o1" },
    { id: "b3", contactId: "i2", type: "investor_committed", at: at(25), source: "deal", offerId: "o2" },
  ];
  const f = buildFlow({ ...win, events });
  assert.equal(stageOf(f, "closed").count, 1);
  assert.equal(stageOf(f, "buyer").count, 2, "one buyer committing twice to one deal is one buyer");
});

test("Assigned / closed counts a deal once, when it first closed, however many timeline rows say so", () => {
  // o1 closed in the window. Its rows: the live write, and the same close
  // read back from the contact's ledger with no offer on it and the address
  // spelled the GHL way. o2 was assigned three weeks ago and its closing
  // went in this week: not a new close. o3 fell through.
  const offers = [
    { id: "o1", contactId: "c1", address: "12 Test Ave NE, Seattle, WA 98105", status: "accepted",
      deal: { stage: "closed", stageHistory: [{ stage: "under_contract", ts: at(400) }, { stage: "assigned", ts: at(30) }, { stage: "closed", ts: at(29) }] } },
    { id: "o2", contactId: "c2", address: "34 Sample St, Kent, WA 98030", status: "accepted",
      deal: { stage: "closed", stageHistory: [{ stage: "under_contract", ts: new Date(NOW - 30 * D).toISOString() }, { stage: "assigned", ts: new Date(NOW - 21 * D).toISOString() }, { stage: "closed", ts: at(10) }] } },
    { id: "o3", contactId: "c3", address: "56 Other Rd, Renton, WA 98055", status: "accepted",
      deal: { stage: "fell_through", stageHistory: [{ stage: "under_contract", ts: at(100) }, { stage: "fell_through", ts: at(20) }] } },
  ];
  const events = [
    { id: "l1", contactId: "c1", type: "deal_stage", at: at(30), source: "deal", offerId: "o1", address: "12 Test Ave NE, Seattle, WA 98105", data: { stage: "assigned" } },
    { id: "l2", contactId: "c1", type: "deal_stage", at: at(29), source: "deal", offerId: "o1", address: "12 Test Ave NE, Seattle, WA 98105", data: { stage: "closed" } },
    { id: "g1", contactId: "c1", type: "deal_stage", at: at(36), source: "import", address: "12 Test Avenue Northeast, Seattle, WA 98105", data: { stage: "closed", phrase: "closed" } },
    { id: "l3", contactId: "c2", type: "deal_stage", at: at(10), source: "deal", offerId: "o2", address: "34 Sample St, Kent, WA 98030", data: { stage: "closed" } },
  ];
  const f = buildFlow({ ...win, offers, events, itemsFor: "closed" });
  assert.equal(stageOf(f, "closed").count, 1);
  assert.deepEqual(f.items.map((i) => i.offerId), ["o1"]);
});

test("the contract arrow is measured against prices agreed, not counters", () => {
  const offers = [
    { id: "o1", contactId: "c1", status: "accepted", createdAt: at(90), statusHistory: [{ status: "accepted", ts: at(40) }], deal: { stage: "under_contract", createdAt: at(30) } },
    { id: "o2", contactId: "c2", status: "sent", createdAt: at(90), agreed: { amount: 300000, at: at(35) } },
    // Countered and never agreed: not in the arrow's base.
    { id: "o3", contactId: "c3", status: "countered", createdAt: at(90), floatSentAt: at(80), statusHistory: [{ status: "countered", ts: at(50) }] },
  ];
  const events = [{ id: "p1", contactId: "c1", type: "deal_promoted", at: at(30), source: "deal", offerId: "o1" },
    { id: "p2", contactId: "c4", type: "deal_promoted", at: at(29), source: "deal", offerId: "o4" }];
  const s = stageOf(buildFlow({ ...win, offers, events }), "contract");
  assert.equal(s.count, 2);
  assert.equal(s.conversion, 100, "two contracts over two prices agreed, capped");
  const one = stageOf(buildFlow({ ...win, offers, events: events.slice(0, 1) }), "contract");
  assert.equal(one.conversion, 50, "one contract of two prices agreed");
});

test("'by you' splits the machine, you and them, and counts the texts you typed in GHL", () => {
  const events = [
    { id: "r1", contactId: "a1", type: "text_summary", at: at(30), source: "conversation", data: { inbound: "might have one" } },
    { id: "c1", contactId: "a2", type: "call_summary", at: at(29), source: "call", data: { durationSec: 120, summary: "talked it through" } },
    { id: "b1", contactId: "i1", type: "investor_committed", at: at(20), source: "deal", offerId: "o1" },
    { id: "h1", contactId: "a1", type: "hand_reply", at: at(28), source: "operator", data: {} },
    { id: "h2", contactId: "a3", type: "hand_reply", at: at(27), source: "operator", data: {} },
  ];
  const f = buildFlow({ ...win, events });
  const replied = stageOf(f, "replied");
  assert.deepEqual([replied.machine, replied.you, replied.them], [0, 0, 2], "their text and their call are theirs, not yours");
  assert.deepEqual([stageOf(f, "talked").you, stageOf(f, "buyer").them], [1, 1]);
  assert.equal(f.totals.messages.handTexts, 2);
  assert.equal(f.totals.you, 3, "the call and the two texts you typed");
  assert.equal(f.totals.them, 3, "two agents answering and a buyer committing");
});

test("Replied counts each agent once from the recorded inbound text, with or without a summary", () => {
  const events = [
    { id: "i1", contactId: "a1", type: "inbound_received", at: at(30), source: "ghl", data: {} },
    { id: "t1", contactId: "a1", type: "text_summary", at: at(29), source: "conversation", data: { inbound: "yes I have one" } },
    // The drafter wrote no summary for this one.
    { id: "i2", contactId: "a2", type: "inbound_received", at: at(28), source: "ghl", data: {} },
    { id: "i3", contactId: "b1", type: "inbound_received", at: at(28), party: "investor", source: "ghl", data: {} },
  ];
  assert.equal(stageOf(buildFlow({ ...win, events }), "replied").count, 2);
});
