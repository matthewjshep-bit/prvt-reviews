// Asks of an agent's that were held for a reason nobody was told about (the
// 2026-12-12 audit). Made-up words, people and streets.
import { test } from "node:test";
import assert from "node:assert/strict";
import { strandedAskOf, asksUs, tellsOfAHouse } from "./stranded-asks.js";
import { needsMattByContact, needsMattPassDue, counterCallRows } from "./needs-matt.js";
import { normalizeConversationAi } from "./conversation-ai.js";

// A Thursday, 2pm Pacific.
const NOW = Date.parse("2026-12-10T22:00:00.000Z");
const ago = (h) => new Date(NOW - h * 3600000).toISOString();
const held = (over = {}) => ({ id: "d1", contactId: "c1", party: "agent", status: "draft", intent: "question", inboundKind: "text",
  inbound: "Who is this?", reply: "Matt here", needsHuman: false, flags: ["reads like a machine: reach out"],
  propertyAddress: "4 Larch Ln, Kent, WA", createdAt: ago(6), ...over });
const row = (d, offerId = null) => ({ id: `draft:${d.id}`, kind: "draft_waiting", draftId: d.id, contactId: d.contactId, address: d.propertyAddress, offerId });
const on = { offDays: [], stranded: true };
const need = (d, ctx = {}) => needsMattByContact([row(d, ctx.offerId)], { drafts: [d], now: NOW, heldReplies: on, ...ctx }).get(d.contactId);

const IN_WRITING = { intent: "realm_yes", inbound: "Probably not, but send something in writing and I'll present it.",
  flags: ["the offer didn't go out: no open offer to send"] };
const HIS_TEXT = { intent: "other", inbound: "480k?", flags: [], autoSend: { reason: "you replied to them 23 minutes ago — you have the thread" } };

test("an agent who asked for our offer in writing, when there was none to send, lands on Needs Matt at once", () => {
  const n = need(held({ ...IN_WRITING, createdAt: ago(0.5) }));
  assert.equal(n.kind, "paper");
  assert.match(n.why, /asked for our offer in writing on 4 Larch Ln/);
  assert.doesNotMatch(n.why, /Probably not|present it/, "their words stay off the card");
});

test("an agent who answered a text Matt typed himself lands on Needs Matt, even on a house we passed", () => {
  assert.equal(need(held(HIS_TEXT))?.reason, "your_thread");
  const counter = held({ ...HIS_TEXT, intent: "counter", flags: ["a counter is a person's call"],
    exception: { kind: "counter_band", theirAmount: 480000, checks: [{ name: "offer_live", ok: false }] }, createdAt: ago(30) });
  const passed = { offerId: "o1", walkedAway: new Set(["o1"]) };
  assert.equal(need(counter, passed)?.kind, "paper", "paper, so the pass clock can't touch it");
  assert.equal(need({ ...counter, autoSend: {} }, passed), undefined, "their number on a passed house, with no text of his, stays answered by the pass");
});

test("a plain question, or a fixer they told us about, held only for wording lands after the same four working hours", () => {
  assert.equal(need(held())?.reason, "held_question");
  assert.equal(need(held({ createdAt: ago(2) })), undefined, "two hours in, the Desk still has it");
  assert.equal(need(held({ intent: "investor_open", inbound: "I have one in Yelm, short sale, needs work" }))?.reason, "held_house");
  assert.equal(need(held({ createdAt: ago(24 * 15) })), undefined, "older than two weeks never lands");
});

test("small talk, a no, an opt-out, a buyer, a call and a homeowner on a luxury lot never land as a stranded ask", () => {
  const off = [
    held({ inbound: "Nothing right now, thanks", intent: "investor_open" }),
    held({ inbound: "Sounds good, will do!", intent: "status_check" }),
    held({ inbound: 'Liked "Anything need work over there?"', intent: "other" }),
    held({ inbound: "No fixers, nothing that needs work", intent: "investor_open" }),
    held({ intent: "opt_out", inbound: "Who is this? Stop" }),
    held({ intent: "wants_call", inbound: "Can you call me?" }),
    held({ party: "investor" }),
    held({ inboundKind: "call" }),
    held({ partySource: "lot_owner", inbound: "Are you a broker?" }),
    held({ autoSend: { code: "owner_lane" }, inbound: "Are you a broker?" }),
  ];
  for (const d of off) assert.equal(need(d), undefined, d.inbound);
});

test("a stranded ask leaves once Matt texts or talks to them, or they write again", () => {
  const d = held();
  assert.equal(need(d, { events: [{ type: "hand_reply", contactId: "c1", at: ago(1) }] }), undefined);
  assert.equal(need(d, { events: [{ type: "call_summary", contactId: "c1", at: ago(1), data: { durationSec: 240 } }] }), undefined);
  assert.equal(need(d, { events: [{ type: "hand_reply", contactId: "c1", at: ago(9) }] })?.kind, "paper", "a text of his from before theirs doesn't answer it");
  const newer = { ...d, id: "d2", status: "sent", inbound: "Never mind, found you", createdAt: ago(1) };
  assert.equal(need(d, { heldReplies: { ...on, drafts: [newer] } }), undefined);
});

test("a stranded ask never doubles up with a price card, never hides it, and never starts a pass", () => {
  const d = held(IN_WRITING);
  const price = { id: "price_it:o9", kind: "price_it", contactId: "c1", offerId: "o9", address: "9 Elm St", readyAt: ago(40) };
  for (const rows of [[row(d), price], [price, row(d)]]) {
    const out = needsMattByContact(rows, { drafts: [d], now: NOW, heldReplies: on });
    assert.equal(out.size, 1);
    assert.equal(out.get("c1").kind, "price");
  }
  const alone = { ...need(d), landedAt: ago(24 * 10) };
  assert.equal(needsMattPassDue(alone, NOW, { offDays: [] }), false, "ten days on the card, still no pass");
});

test("stranded asks ship off and need held replies on", () => {
  assert.equal(normalizeConversationAi({ heldToNeedsMatt: { enabled: true, sentFlagged: true } }).heldToNeedsMatt.stranded, false);
  assert.equal(normalizeConversationAi({ heldToNeedsMatt: { stranded: "yes" } }).heldToNeedsMatt.stranded, false);
  const saved = normalizeConversationAi({ heldToNeedsMatt: { enabled: true, stranded: true } });
  assert.equal(normalizeConversationAi(JSON.parse(JSON.stringify(saved))).heldToNeedsMatt.stranded, true, "a second save keeps it");
  assert.equal(need(held(), { heldReplies: { offDays: [] } }), undefined, "held replies alone changes nothing");
  assert.equal(need(held(), { heldReplies: null }), undefined);
});

test("an agent who countered, called and got no call back is one row, until somebody talks to them", () => {
  const offer = { id: "o1", contactId: "c1", address: "4 Larch Ln, Kent, WA", status: "countered", statusAt: ago(24 * 10), sends: [{ ts: ago(24 * 12) }] };
  const call = (h) => ({ type: "call_attempt", contactId: "c1", at: ago(h), data: { direction: "inbound", outcome: "no_answer" } });
  const rows = counterCallRows({ offers: [offer], events: [call(48), call(30)], now: NOW });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].at, ago(30));
  const n = needsMattByContact(rows, { offers: [offer], now: NOW, heldReplies: on }).get("c1");
  assert.equal(n.kind, "paper");
  assert.match(n.why, /countered on 4 Larch Ln, called/);
  const none = (o, ev) => assert.equal(counterCallRows({ offers: [{ ...offer, ...o }], events: ev, now: NOW }).length, 0);
  none({}, [call(30), { type: "hand_reply", contactId: "c1", at: ago(2) }]);
  none({}, [call(30), { type: "call_summary", contactId: "c1", at: ago(2), data: { durationSec: 300 } }]);
  none({}, [call(24 * 11)]); // they rang before they countered
  none({ status: "we_passed" }, [call(30)]);
  none({}, [{ ...call(30), data: { direction: "outbound" } }]);
  none({}, [call(1)]); // the Desk's "they called you" row has it first
});

test("a link's question mark isn't a question, and a house they don't have isn't a house", () => {
  assert.equal(asksUs("https://example.com/home?id=4"), false);
  assert.equal(asksUs("I don't know who this is"), true);
  assert.equal(tellsOfAHouse("Do you buy anything that needs work?"), false);
  assert.equal(tellsOfAHouse("It needs some work but good bones"), true);
  assert.equal(strandedAskOf(null), null);
});
