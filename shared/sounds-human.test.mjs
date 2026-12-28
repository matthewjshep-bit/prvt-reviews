// The 2026-12-28 voice audit: 243 replies the bot sent in ten days, read
// against the threads. Each test is one way it sounded like a form.
import test from "node:test";
import assert from "node:assert/strict";
import { voiceFlags, hardVoiceKeys, trimStockOpener } from "./voice.js";
import { asksIfBot, onlyAsksIfBot } from "./check-in.js";
import { askedAlready } from "./asked-already.js";
import { keepsOwnWords, QUALIFY_ASK_RX, QUALIFY_ASKS, QUALIFY_PASSES, QUALIFY_CLOSED, ourReplyPasses } from "./flip-read.js";
import { voiceScore } from "./voice-score.js";

const hard = (text) => hardVoiceKeys(voiceFlags({ text, kind: "reply" }));

test("an agent who says we sound like a script or an AI is heard, however they put it", () => {
  for (const t of [
    "You are either 100% committed to your script or you are good AI.  I'm not sure.",
    "Are you actually texting me or are you having AI generate texts for you? I'm confused by your last message.",
    "So am I talking to an AI assistant right now!",
    "Is this a bot?",
  ]) { assert.equal(asksIfBot(t), true, t); assert.equal(onlyAsksIfBot(t), true, t); }
  for (const t of [
    "I have a team of 18 agents to agentic Ai and two full-time dealers",
    "I can send you photos ai took of the interior",
    "The seller had a script for the movie shot there",
    "I use AI to write my listings",
    "Let me read the inspection report",
  ]) assert.equal(asksIfBot(t), false, t);
});

test("a reply never files their answer back at them", () => {
  for (const t of ["485k noted. How soon does the seller need to close?", "Firm at 375, noted. Is it vacant?", "1.6 to 1.8m, got it. What's the timeline?", "Got the address on this one."]) {
    assert.ok(hard(t).includes("reads their answer back"), t);
  }
  for (const t of ["As noted in the letter, we close in 14 days", "Haven't got it yet", "I got it from the listing"]) assert.deepEqual(hard(t), [], t);
});

test("the seller's number and the seller's timing are two different texts", () => {
  assert.ok(hard("I'll take a look at that one. What's the seller hoping to get, and how soon do they need to move?").includes("two questions about the seller at once"));
  assert.deepEqual(hard("What's the seller hoping to get?"), []);
  assert.deepEqual(hard("How soon do they need to move?"), []);
  for (const q of QUALIFY_ASKS) assert.deepEqual(hard(q), [], q);
});

test("the bot never says it's a real person", () => {
  for (const t of ["Fair enough, this is just how I text these days. Still real and still buying though.", "I'm a real person, promise", "Ha, not a bot"]) assert.ok(hard(t).includes("claims to be a person"), t);
  for (const t of ["I'm a real estate buyer", "Sounds like real work there", "That's a real project"]) assert.deepEqual(hard(t), [], t);
});

test("a stock opener comes off and what was worth saying goes", () => {
  for (const [a, b] of [
    ["Sounds good, whenever you get to it.", "Whenever you get to it."],
    ["Sounds good, James. Whenever you get a chance.", "Whenever you get a chance."],
    ["Understood, appreciate you digging in.", "Appreciate you digging in."],
    ["Got it, no rush on that one then.", "No rush on that one then."],
    ["Got it. Sounds good, take your time with it.", "Take your time with it."],
  ]) assert.equal(trimStockOpener(a), b);
  // Nothing left worth sending, or the words belong to the sentence.
  for (const t of ["Sounds good!", "Sounds good, talk then.", "Sounds good on spring, thanks for the update.", "Yep, North Bend works."]) assert.equal(trimStockOpener(t), t);
});

test("a price and a closing date they already gave are not asked for again", () => {
  const deal = "We may have a last minute deal that needs to close by the end of this year. The buyer may pull out. 375k purchase. 575 k resale";
  assert.deepEqual(askedAlready({ reply: "What's the seller hoping to get out of it?", inbound: deal }), ["price"]);
  assert.deepEqual(askedAlready({ reply: "How soon does the seller need to close?", inbound: "Purchase is 375. Need to close this coming week." }), ["timing"]);
  // Told us in the text before last, before we had ever asked.
  const now = Date.parse("2026-12-24T20:00:00Z");
  const transcript = [`[2026-12-24 18:00] THEM sms: ${deal}`, "[2026-12-24 18:05] US sms: How rough is it?", "[2026-12-24 18:30] THEM sms: The roof is old, not leaking."].join("\n");
  assert.deepEqual(askedAlready({ reply: "What's the seller hoping to get out of it?", transcript, inbound: "The roof is old, not leaking.", now }), ["price"]);
  // A new house since then: their number was for the other one.
  const other = [`[2026-12-24 18:00] THEM sms: ${deal}`, "[2026-12-24 18:05] US sms: How rough is it?", "[2026-12-24 18:30] THEM sms: Also have 918 20th St SE"].join("\n");
  assert.deepEqual(askedAlready({ reply: "What's the seller hoping to get on it?", transcript: other, inbound: "Also have 918 20th St SE", now }), []);
});

test("the bot's own words go when they already do the scripted line's job", () => {
  assert.equal(keepsOwnWords({ move: "pass", reply: "Ha, too nice for us then. Got anything uglier coming up?" }), true);
  assert.equal(keepsOwnWords({ move: "ask", reply: "Last minute is my favorite kind. How rough is it, roof and foundation stuff or mostly cosmetic?" }), true);
  // A number promised, a pass that isn't one, no question about the house: the scripted line stands.
  for (const [move, reply] of [
    ["ask", "I'll run the numbers with underwriting today. Is it roof stuff or cosmetic?"],
    ["ask", "Sounds good, send it over."],
    ["ask", "Is it cosmetic? What's the seller want? How soon?"],
    ["pass", "I'll take a look. Got anything else?"],
    ["pass", "Too nice for us."],
    ["ask", ""],
  ]) assert.equal(keepsOwnWords({ move, reply }), false, reply);
});

test("the scripted lines still do their jobs in the new words", () => {
  for (const q of QUALIFY_ASKS) assert.match(q, QUALIFY_ASK_RX);
  for (const p of [...QUALIFY_PASSES]) assert.equal(ourReplyPasses(p), true, p);
  for (const t of [...QUALIFY_ASKS, ...QUALIFY_PASSES, ...QUALIFY_CLOSED]) assert.doesNotMatch(t, /honest read|on your radar/i);
  // Old wording already in a thread still counts as having asked.
  assert.match("Honest read, real repairs like roof, foundation or systems, or more of a refresh? And what's the seller's situation?", QUALIFY_ASK_RX);
});

test("the voice score counts replies the bot sent, by who they went to, and names no one", () => {
  const d = (reply, over = {}) => ({ id: "x", party: "agent", status: "sent", inbound: "hi", reply, contactName: "Pat Doe", createdAt: "2026-12-20T00:00:00Z", ...over });
  const s = voiceScore([
    d("485k noted. How soon does the seller need to close?"),
    d("Ha, too pretty for us. Got anything uglier?"),
    d("Got anything else that needs work, on or off market?"),
    d("Yep, still available.", { party: "investor" }),
    d("never went", { status: "draft" }), d("a text we started", { inbound: "" }),
  ]);
  assert.equal(s.agent.n, 3);
  assert.equal(s.agent.tells, 1);
  assert.equal(s.agent.touch, 1);
  assert.equal(s.agent.pitch, 2);
  assert.equal(s.investor.n, 1);
  assert.doesNotMatch(JSON.stringify(s), /Pat|485k/);
});
