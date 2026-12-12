// our-word.test.mjs — a reply that buys the house, takes on a job, or talks
// price on a house nobody has placed. Names, streets and words are invented.

import test from "node:test";
import assert from "node:assert/strict";
import { commitsUs, commitFlags, takesAnErrand, errandFlags, bringsAHouse, needAddressFlags, NEED_ADDRESS_FLAG, OUR_WORD_HOLD_RX } from "./our-word.js";

test("telling an agent to secure the house for us is a yes only Matt can give", () => {
  for (const reply of [
    "Yes please, lock it up for us with an inspection period.",
    "Please go ahead and secure that one.",
    "Sounds great, we'll take it.",
    "Lock it up for us and I'll look tomorrow.",
    "We'll get our highest and best in by Thursday, maybe 310ish.",
    "Please put it under contract.",
    "That works. Deal!",
  ]) {
    assert.ok(commitsUs(reply), reply);
    const [flag] = commitFlags(reply);
    assert.match(flag, /\byours to\b/, "the words that put it on Needs Matt");
    assert.match(flag, OUR_WORD_HOLD_RX);
  }
});

test("interest, a condition, and our sent number are not a yes to the house", () => {
  for (const reply of [
    "Still interested. What's the seller hoping to get?",
    "If she gets there, we'll take it.",
    "Our inspection happens once we're under contract, not before.",
    "How soon are they looking to close if we move forward?",
    "Guess that one's locked up with the other buyer.",
    "Our 410k on 12 Elm stands.",
    "No big deal. Anything else that needs work?",
    "I'll take it from here, thanks.",
    "Great deal on that one, congrats.",
    "Could you write it up on NWMLS forms at 410 for us to sign?",
  ]) assert.equal(commitsUs(reply), "", reply);
});

test("a promise to call or chase somebody outside the thread is a job the bot can't do", () => {
  for (const reply of [
    "Sorry to hear that. I'll call Acme Alarm this afternoon and have the service cancelled.",
    "I'll get on Riley today and make sure the form goes out.",
    "Thanks, I'll reach out to Jordan directly.",
    "Good to know, I'll just call the listing agent.",
    "I'll have the utilities turned off this week.",
    "I'll reach out to her there.",
  ]) {
    assert.ok(takesAnErrand(reply), reply);
    assert.match(errandFlags(reply)[0], /\byours to\b/);
  }
});

test("talking to the person in the thread is not an errand", () => {
  for (const reply of [
    "I'll reach out when something fits.", "I'll reach out again down the road.", "I'll check back in a few weeks.",
    "Call me whenever, or text here.", "I'll text you the number once it's set.", "I'll send the next one that fits.",
    "If he wants to talk it through I can call him or you.", "I'll get back to you.", "I'll look at the photos on Alder.",
  ]) assert.equal(takesAnErrand(reply), "", reply);
});

test("an agent with a house coming up is asked where it is before anything is promised on it", () => {
  const theirs = "I have a lake property available";
  assert.equal(bringsAHouse(theirs), true);
  const ask = (reply, over = {}) => needAddressFlags({ reply, intent: "deal_available", address: "", inbound: theirs, known: [], ...over });
  assert.deepEqual(ask("Great, let's jump on that one. What number does he want?"), [NEED_ADDRESS_FLAG]);
  assert.deepEqual(ask("Good to hear. What's the full address?"), [], "it asked");
  assert.deepEqual(ask("What's he hoping to get?", { inbound: "I have a lake property available at 4410 Alder Rd" }), [], "they said where");
  assert.deepEqual(ask("What's he hoping to get?", { inbound: "I have a lake property available https://listings.example/9" }), [], "they linked it");
  assert.deepEqual(ask("What's he hoping to get?", { address: "4410 Alder Rd, Yelm" }), [], "we know the house");
  assert.ok(NEED_ADDRESS_FLAG.length <= 200, "rides back to the model whole");
});

test("a number promised on a place with no house number is held even when another house of theirs is on file", () => {
  const args = { reply: "Let me push to get our number finished ahead of your listing date.", intent: "deal_available", inbound: "probably early next week", known: ["88 Larkspur Ln, Tacoma"] };
  assert.deepEqual(needAddressFlags({ ...args, address: "Alder Lake" }), [NEED_ADDRESS_FLAG]);
  assert.deepEqual(needAddressFlags({ ...args, address: "" }), [], "most likely the house on file");
  assert.deepEqual(needAddressFlags({ ...args, address: "Larkspur Ln" }), [], "that is the house on file");
});

test("no house, a sold house, or our own pass never asks for an address", () => {
  for (const inbound of ["I don't have anything right now", "My listing sold last week", "I have a buyer looking for a house", "Nothing at the moment"]) {
    assert.equal(bringsAHouse(inbound), false, inbound);
  }
  assert.deepEqual(needAddressFlags({ reply: "Going to pass on that one, not a fit for us.", intent: "deal_available", inbound: "I have a duplex available" }), []);
  assert.deepEqual(needAddressFlags({ reply: "Will do.", intent: "small_talk", inbound: "I have a duplex available" }), []);
});
