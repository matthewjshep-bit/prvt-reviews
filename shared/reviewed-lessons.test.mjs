// reviewed-lessons.test.mjs — what Matt corrected, shown the next time it fits.
import test from "node:test";
import assert from "node:assert/strict";
import { lessonsFrom, pickLessons, lessonsText, teachable, topicsOf } from "./reviewed-lessons.js";
import { laneOfDraft } from "./draft-lane.js";
import { gatherSignals, screenProposals, applyProposal, revertProposal } from "./coach.js";
import { normalizeConversationAi } from "./conversation-ai.js";

const NOW = Date.parse("2026-12-10T18:00:00Z");
const ago = (d) => new Date(NOW - d * 86400000).toISOString();
let n = 0;
const edit = (o = {}) => ({ id: `d${++n}`, party: "agent", partySource: "tags", status: "sent", edited: true, autoSent: false, contactName: "Robin Vale", createdAt: ago(5), sentAt: ago(5),
  inbound: "It's fully remodeled, move in ready", reply: "I completely understand! Would you consider an offer anyway?", sentText: "Probably not one for us then. Got anything rougher?", ...o });

test("an agent's turnkey text gets the reply Matt already rewrote for one, and a question about funds doesn't", () => {
  const { lessons } = lessonsFrom({ drafts: [edit()], now: NOW });
  const [l] = pickLessons({ lessons, lane: "agent", message: "Honestly this one is turnkey, seller redid everything" });
  assert.equal(l.weSaid, "Probably not one for us then. Got anything rougher?");
  assert.match(lessonsText([l]), /He sent: "Probably not one for us then/);
  assert.deepEqual(pickLessons({ lessons, lane: "agent", message: "Can you send proof of funds?" }), [], "nothing that fits is nothing");
  assert.equal(lessonsText([]), "");
});

test("the four lanes never see each other's corrections, and a draft whose lane isn't known teaches nobody", () => {
  const drafts = [
    edit({ id: "agent" }),
    edit({ id: "owner", partySource: "lot_owner" }),
    edit({ id: "owner2", party: "owner", partySource: "lot-finder" }),
    edit({ id: "buyer", party: "investor", lane: "" }),
    edit({ id: "builder", party: "investor", lane: "builder" }),
    edit({ id: "old-buyer", party: "investor" }),
  ].map((d, i) => ({ ...d, sentText: `${d.sentText} ${"abcdef"[i]}` }));
  const { lessons, skipped } = lessonsFrom({ drafts, now: NOW });
  const ids = (lane) => pickLessons({ lessons, lane, message: "it's turnkey", max: 9 }).map((l) => l.id).sort();
  assert.deepEqual(ids("agent"), ["agent"]);
  assert.deepEqual(ids("owner"), ["owner", "owner2"]);
  assert.deepEqual(ids("investor"), ["buyer"]);
  assert.deepEqual(ids("builder"), ["builder"]);
  assert.deepEqual(ids(""), []);
  assert.equal(skipped["can't tell whose lane it was"], 1);
  assert.equal(laneOfDraft({ party: "investor" }), "");
});

test("only what a person reviewed teaches: not a reply the bot sent, one sent as written, or one you answered in GHL", () => {
  const { lessons } = lessonsFrom({ now: NOW, drafts: [
    edit({ autoSent: true }), edit({ edited: false }), edit({ status: "dismissed", edited: false, answeredBy: "you", answeredWith: "just signed thanks" }),
    edit({ sentAt: ago(400), createdAt: ago(400) }), edit({ outbound: { kind: "check_in" } }),
  ] });
  assert.equal(lessons.length, 0);
});

test("a correction that names an amount, a house, a link, a phone or a promise is never shown on another thread", () => {
  for (const sentText of ["We'd land around 410k", "I can do $300,000", "Call me at 206-555-0100", "How about 2210 Quarry Ave N?", "It's at https://example.com/x", "I'll have numbers for you tomorrow", "We'd drop our fee",
    "Would the seller take something closer to 460 or so?", "Expect to have an answer to you by 2pm", "Ok will provide", "I'll give you a call", "I can check"]) {
    assert.equal(teachable(sentText, { ours: true }), false, sentText);
  }
  const { lessons, skipped } = lessonsFrom({ drafts: [edit({ sentText: "We'd land around 410k" }), edit({ inbound: "Seller wants 525k, it's turnkey" })], now: NOW });
  assert.equal(lessons.length, 0);
  assert.equal(Object.values(skipped).reduce((a, b) => a + b, 0), 2, "and the report says how many were left out");
  const named = lessonsFrom({ drafts: [edit({ sentText: "Probably not one for us then, Robin. Got anything rougher?" })], now: NOW }).lessons[0];
  assert.doesNotMatch(named.weSaid, /Robin/, "their name stays on their thread");
  const nick = lessonsFrom({ drafts: [edit({ sentText: "Thanks Teddy, got anything rougher?" })], now: NOW }).lessons[0];
  assert.equal(nick.weSaid, "Thanks, got anything rougher?", "nor the one they go by");
  assert.equal(teachable("Thanks, what's the house need?", { ours: true }), true);
});

test("a note on what was wrong with a draft is shown with the draft it was about; 'should have sent the offer' is not a lesson in wording", () => {
  const d = edit({ id: "held", status: "dismissed", edited: false, sentText: "", dismissedAt: ago(1) });
  const fb = (category, note, at = ago(1)) => ({ id: `e-${category}`, type: "row_feedback", at, data: { draftId: "held", category, note } });
  const told = lessonsFrom({ drafts: [d], events: [fb("too_long", "one line is plenty, then ask for the next one")], now: NOW }).lessons;
  assert.equal(told.length, 1);
  assert.match(lessonsText(told), /His note: Too long: one line is plenty/i);
  assert.match(lessonsText(told), /A draft he turned down: "I completely understand!/);
  assert.equal(lessonsFrom({ drafts: [d], events: [fb("should_have_acted", "just send it")], now: NOW }).lessons.length, 0);
  assert.equal(lessonsFrom({ drafts: [d], events: [fb("right_to_hand_over", "")], now: NOW }).lessons.length, 0);
  const twice = lessonsFrom({ drafts: [d], events: [fb("too_long", "shorter", ago(3)), fb("wrong_tone", "less chipper", ago(1))], now: NOW }).lessons;
  assert.equal(twice.length, 1);
  assert.match(twice[0].note, /less chipper/, "the last word on it");
});

test("the coach is shown what you typed instead, and a lesson off homeowners stays with homeowners", () => {
  const hand = (o) => ({ id: "h1", party: "agent", partySource: "tags", status: "dismissed", answeredBy: "you", dismissedAt: ago(0.1), createdAt: ago(0.2), inbound: "is this a bot?", reply: "Hi!", answeredWith: "Ha, no, it's me. What's the house like?", ...o });
  const s = gatherSignals({ drafts: [hand(), hand({ id: "h2", partySource: "lot_owner" })], now: NOW });
  assert.equal(s.yours.find((y) => y.id === "h1").youSent, "Ha, no, it's me. What's the house like?");
  assert.deepEqual(s.lanes, { h1: "agent", h2: "owner" });
  const propose = (over) => ({ kind: "example", party: "agent", why: "you said it plainer", evidence: ["h2"], theySaid: "is this a bot?", weSay: "No, it's me. How long have you been there?", ...over });
  const screen = (p) => screenProposals([p], { config: {}, knownIds: s.knownIds, lanes: s.lanes, now: NOW });
  const { kept } = screen(propose());
  assert.equal(kept[0].lane, "owner");
  const applied = applyProposal(normalizeConversationAi({}), { ...kept[0], id: "p1" });
  const saved = normalizeConversationAi(applied.config);
  assert.equal(saved.examples.at(-1).lane, "owner", "the lane survives a save");
  assert.equal(revertProposal(saved, applied.undo).examples.length, 0);
  assert.equal(screen(propose({ evidence: ["h1", "h2"] })).dropped[0].reason, "mixes two kinds of conversation");
  assert.match(screen(propose({ kind: "rule", text: "Say who you are first" })).dropped[0].reason, /would reach everyone/);
  assert.equal(screen(propose({ evidence: ["h1"] })).kept[0].lane, undefined);
});

test("learning from corrections is off until switched on", () => {
  assert.equal(normalizeConversationAi({}).learnFromReviews.enabled, false);
  assert.equal(normalizeConversationAi({ learnFromReviews: { enabled: true } }).learnFromReviews.enabled, true);
  assert.ok(topicsOf("What would you pay for it?").includes("our_price"));
});
