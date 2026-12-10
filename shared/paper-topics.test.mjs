import test from "node:test";
import assert from "node:assert/strict";
import { paperTopicsIn, paperHoldFlags, PAPER_HOLD_RX, PAPER_TOPICS } from "./paper-topics.js";

// The 2026-12-10 audit (BOT-5): these went out on their own, filed as a
// question, a status check or "other". The words are the paper, whatever the
// model labelled them.
test("the texts that went out on their own read as paper", () => {
  assert.deepEqual(paperTopicsIn("I'll get you proof of funds, lender contact, and answers on the rest of these today."), ["proof of funds"]);
  assert.deepEqual(paperTopicsIn("…answers and proof of funds over to you today."), ["proof of funds"]);
  assert.deepEqual(paperTopicsIn("Got the disclosures, thanks. I'll pull up the offer and get it signed today."), ["a signature", "disclosures"]);
  assert.deepEqual(paperTopicsIn("pulling it up now to review before signing. Will get back to you shortly"), ["a signature"]);
});

test("each kind of paper is read: proof of funds, signing, disclosures, the PSA, an addendum, an agreement", () => {
  const cases = [
    ["Can you send a POF?", "proof of funds"],
    ["Need a bank letter with the offer", "proof of funds"],
    ["Do you have a pre-approval letter or proof of financing?", "proof of funds"],
    ["Sent the counter over on DocuSign", "a signature"],
    ["It's in dotloop for your signature", "a signature"],
    ["Can you sign it tonight?", "a signature"],
    ["Seller countersigned this morning", "a signature"],
    ["Form 17 is attached", "disclosures"],
    ["Here's the seller disclosure", "disclosures"],
    ["Can you do 7 days on the PSA?", "the PSA"],
    ["I'll write the purchase and sale agreement tonight", "the PSA"],
    ["Want me to send the contract over?", "the PSA"],
    ["I'll draft an addendum for the inspection days", "an addendum"],
    ["Seller wants us to sign a buyer agency agreement first", "an agreement"],
  ];
  for (const [text, topic] of cases) assert.ok(paperTopicsIn(text).includes(topic), `${text} → ${topic}: ${paperTopicsIn(text)}`);
});

test("talk that isn't paper is not read as paper", () => {
  for (const text of [
    "It's under contract with someone else, sorry",
    "It went into contract last week",
    "My contractor says the roof is fine",
    "There's a for sale sign in the yard",
    "No sign of the tenant moving out",
    "Signed up for the showing at 3",
    "What would the seller take on it?",
    "The seller agreed to look at offers Monday",
    "That's a fair point about the foundation",
    "A lot of work, honestly",
  ]) assert.deepEqual(paperTopicsIn(text), [], text);
});

test("our own ask for them to write it up for us to sign is not our paper", () => {
  assert.deepEqual(paperTopicsIn("Could you write it up on NWMLS forms at 410 for us to sign?", { ours: true }), []);
  assert.deepEqual(paperTopicsIn("You're welcome to represent us and write it up on NWMLS forms for our signature.", { ours: true }), []);
  // Their words are read whole: an agent asking whether we'll sign is paper.
  assert.deepEqual(paperTopicsIn("Can you write it up for us to sign?"), ["a signature"]);
  // And our reply still is, past the ask.
  assert.deepEqual(paperTopicsIn("Write it up for us to sign and I'll send proof of funds.", { ours: true }), ["proof of funds"]);
});

test("a reply is held when their text or the reply is about paper, and says which", () => {
  const theirs = paperHoldFlags({ reply: "What's the seller hoping to get?", inbound: "Can you send proof of funds?" });
  assert.equal(theirs.length, 1);
  assert.ok(PAPER_HOLD_RX.test(theirs[0]));
  assert.match(theirs[0], /their text is about proof of funds/);
  const ours = paperHoldFlags({ reply: "I'll get it signed today.", inbound: "Got the counter back" });
  assert.match(ours[0], /the draft talks about a signature/);
  assert.deepEqual(paperHoldFlags({ reply: "", inbound: "Can you send proof of funds?" }), [], "an empty reply sends nothing");
  assert.deepEqual(paperHoldFlags({ reply: "Any word from the seller?", inbound: "Still waiting to hear back" }), []);
});

test("the word list is the six kinds and nothing else", () => {
  assert.deepEqual(PAPER_TOPICS.map((t) => t.topic), ["proof of funds", "a signature", "disclosures", "the PSA", "an addendum", "an agreement"]);
});

// The replay (2026-12-10): "No, Tenant agreement signed for a year." held a
// plain "that rules it out, anything else?" for Matt. A tenant's lease or the
// seller's listing agreement is someone else's paper, not ours.
test("a tenant's signed lease or the seller's listing agreement is not our paper", () => {
  for (const text of [
    "No, Tenant agreement signed for a year.",
    "There's a lease signed through August",
    "Tenants just signed a new lease",
    "The rental agreement runs month to month",
    "Seller's listing agreement expires in March",
  ]) assert.deepEqual(paperTopicsIn(text), [], text);
  // Ours still is, in the same breath.
  assert.deepEqual(paperTopicsIn("Tenant agreement signed for a year, and I'd need proof of funds"), ["proof of funds"]);
  assert.deepEqual(paperTopicsIn("Lease is signed. Can you sign the PSA today?"), ["a signature", "the PSA"]);
});
