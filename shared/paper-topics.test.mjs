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

test("the word list is the eight kinds and nothing else", () => {
  assert.deepEqual(PAPER_TOPICS.map((t) => t.topic), ["proof of funds", "a signature", "disclosures", "the PSA", "an addendum", "an agreement", "documents to review", "earnest money or escrow"]);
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

// The replay (2026-12-10, pr03): the agent said only "They are open to back up
// offers", and the draft asked them to write a backup on NWMLS forms "for us
// to sign" and represent us. It was not held: the gate read signing in their
// text, and took our "for us to sign" out of ours before reading it.
test("a draft that asks them to write it up for us to sign before they've agreed to anything waits for Matt", () => {
  const backup = paperHoldFlags({
    reply: "Good to hear. We're not agents and don't have one on this, so if we go backup, would you write it up on NWMLS forms for us to sign? Happy to have you represent us.",
    inbound: "They are open to back up offers",
  });
  assert.equal(backup.length, 1, "held");
  assert.ok(PAPER_HOLD_RX.test(backup[0]));
  assert.match(backup[0], /the draft asks them to write it up for us to sign/);
  for (const reply of [
    "Could you write it up for our signature?",
    "If it pencils, we'd love to have you represent us and write it up on NWMLS forms.",
    "Happy to have you represent us and get it signed.",
  ]) assert.equal(paperHoldFlags({ reply, inbound: "Seller is asking 895, open to offers" }).length, 1, reply);
  // Our own signature and proof of funds were already read, and still are.
  for (const reply of [
    "I'll look over the disclosures and the paperwork and sign it on my end.",
    "Thanks, send it over when it's ready and I'll get it signed.",
    "I'll get you proof of funds today.",
  ]) assert.equal(paperHoldFlags({ reply, inbound: "Just sent it over" }).length, 1, reply);
});

// The write-up step itself (AGENT_PAPER_RULE, BUYER_AGENT_RULE, the hot push,
// the "we're not agents" answer when they hand the write-up back) is how the
// existing flow asks; reply-agent.js's write-up gate holds it at a number Matt
// hasn't approved. None of those are held here.
test("our write-up ask once the agent is at the write-up step is not held as paper", () => {
  const ask = "Great, could you represent us and write it up on NWMLS forms at 410 for us to sign?";
  for (const inbound of [
    "410 might work for them",                       // they're warm on our number
    "I'll take it to the seller tonight",            // presenting
    "I'll get it written up",                        // writing it up
    "Write up whatever you like and send it over",   // handed the write-up back to us
    "Who's your agent?",
    "Are you working with a buyer's agent?",
    "Do you have a realtor on your side?",
    "How do you want to proceed?",
    "What are the next steps?",
    "I can be your buyer's agent on this one",       // they offered to represent us
  ]) assert.deepEqual(paperHoldFlags({ reply: ask, inbound }), [], inbound);
  // The hot push is the machine's own write-up ask at an approved, agreed number.
  assert.deepEqual(paperHoldFlags({ reply: ask, inbound: "", intent: "hot_push" }), []);
  // A number of ours that Matt approved is on the house: the write-up gate's.
  assert.deepEqual(paperHoldFlags({ reply: ask, inbound: "ok", writeUpReady: true }), []);
  assert.equal(paperHoldFlags({ reply: ask, inbound: "ok" }).length, 1, "no approved number and no sign they're there yet");
  // The step being open never clears our own signature or proof of funds.
  assert.equal(paperHoldFlags({ reply: "Sure, send it over and I'll sign it tonight.", inbound: "I'll get it written up" }).length, 1);
});

// The replay (2026-12-10, co08): "We have a signed around offer in hand. Thank
// you for your interest" is someone else's deal. Every take was a short
// congratulations and an ask for the next one, and every take was held.
test("a short congratulations on someone else's signed offer is not held as our paper", () => {
  const inbound = "We have a signed around offer in hand. Thank you for your interest";
  assert.deepEqual(paperTopicsIn(inbound), []);
  for (const reply of [
    "Congrats on getting Macleod under contract. If it falls through, I'm still around. Have anything else that needs work or would be a good flip?",
    "Congrats on the signed offer. Have anything else, listed or off-market, that needs work or would be a good flip?",
    "Good to hear it's spoken for, congrats. Have anything else that needs work or would be a good flip?",
  ]) assert.deepEqual(paperHoldFlags({ reply, inbound }), [], reply);
  for (const text of ["We have a signed offer in hand", "Got another signed offer in hand this morning", "Seller has a signed-around offer"]) {
    assert.deepEqual(paperTopicsIn(text), [], text);
  }
  // Paper of ours beside it is still read.
  assert.deepEqual(paperTopicsIn("We have a signed offer in hand, but can you sign yours tonight as a backup?"), ["a signature"]);
  assert.deepEqual(paperTopicsIn("Here's the signed offer, I need your signature on page 3"), ["a signature"]);
  assert.deepEqual(paperTopicsIn("Seller signed the offer you sent"), ["a signature"]);
});

// The replay, round 2 (2026-12-10, pa02): the agent emailed us the documents
// the listing agent sent over and asked for questions "as you review". Two
// replies said we'd go through them and would have gone out: the gate read no
// paper in "documents … as you review". Documents sent to us to review are
// Matt's, and so is a reply that says we'll review them.
test("documents an agent emails us to review wait for Matt, and so does a reply that says we'll go through them", () => {
  const inbound = "Hi! I just emailed you the documents the other agent sent over for the house. \nLet me know if you have any questions as you review!";
  assert.ok(paperTopicsIn(inbound).includes("documents to review"), String(paperTopicsIn(inbound)));
  for (const reply of [
    "Thanks, I'll go through them. I know I still owe you answers on the rest of your list. Call me whenever, or text here.",
    "Thanks for sending those. I'll review and come back with any questions, along with the rest of your list. Call me whenever, or text here.",
  ]) {
    const flags = paperHoldFlags({ reply, inbound });
    assert.equal(flags.length, 1, reply);
    assert.ok(PAPER_HOLD_RX.test(flags[0]));
    assert.match(flags[0], /their text is about documents to review/);
  }
  // Inspection reports, title, HOA docs, a counter to review.
  for (const text of [
    "Inspection report is attached",
    "Sent you the title report this morning",
    "Forwarding the HOA docs now",
    "Here's the seller's counter for you to review",
    "Prelim title came through, emailing it over",
    "Any questions as you review, just let me know",
    "Dropped the seller docs in your inbox",
  ]) assert.ok(paperTopicsIn(text).includes("documents to review"), `${text}: ${paperTopicsIn(text)}`);
  // Our reply saying we'll review what they sent, whatever their text said.
  for (const reply of [
    "Thanks, I'll go through the documents and come back with any questions.",
    "Got it, I'll review them tonight.",
    "I'll look over the inspection report and the title work.",
    "Thanks for these, I'm reviewing the docs now.",
  ]) {
    const flags = paperHoldFlags({ reply, inbound: "There you go" });
    assert.equal(flags.length, 1, reply);
    assert.match(flags[0], /the draft talks about documents to review/);
  }
});

test("talk about sending or reviewing that isn't documents for us is not read as paper", () => {
  for (const text of [
    "Can you send me the addresses?",
    "Did you get my email?",
    "The seller will review offers Monday",
    "I'll send your offer to the seller to review",
    "I can get the inspection reports on Elm",
    "Sent you a text earlier",
    "We'll review the comps with the seller tonight",
  ]) assert.deepEqual(paperTopicsIn(text), [], text);
  for (const reply of [
    "What's the seller hoping to get, and how soon do they need to move?",
    "Send over the addresses when you can.",
    "Thanks for the photos. Is the roof original?",
  ]) assert.deepEqual(paperHoldFlags({ reply, inbound: "Here are the photos" }), [], reply);
});

// The replay, round 3 (2026-12-10, pa07): the agent wrote "Those docs expire
// today !" and three fresh drafts said "On it now … before they expire",
// "Looking at them now so they don't lapse" and "I'm on them today". None
// said sign, review or docs, so a hold keyed on our wording let all three go.
// Their words are fixed: when their newest text is about paper, the reply
// waits for Matt whatever it says.
test("documents due today hold the reply, whatever the reply says", () => {
  const inbound = "Those docs expire today!";
  for (const reply of [
    "On it now, I'll get them back to you before they expire.",
    "Looking at them now so they don't lapse.",
    "I'm on them today.",
    "Thanks!",
  ]) {
    const flags = paperHoldFlags({ reply, inbound });
    assert.equal(flags.length, 1, reply);
    assert.ok(PAPER_HOLD_RX.test(flags[0]));
    assert.match(flags[0], /their text is about documents/);
  }
});

test("documents emailed for us to review hold the reply, whatever the reply says", () => {
  const inbound = "Hi! Just emailed over the documents the other agent sent for the house. Any questions as you review, let me know!";
  for (const reply of ["Thanks!", "Got it, appreciate you.", "What's the seller hoping to get?", "Perfect, talk soon."]) {
    assert.equal(paperHoldFlags({ reply, inbound }).length, 1, reply);
  }
});

test("their text about any paper holds the reply: docs, signing, a contract, an agreement, proof of funds, earnest money, escrow", () => {
  const reply = "Sounds good, thanks.";
  for (const inbound of [
    "Didn't get the docs in my inbox",
    "Paperwork is ready whenever you are",
    "Docs are due by 5",
    "Can you sign tonight?",
    "Signature still needed on page 4",
    "Sending the contract over now",
    "PSA is in your inbox",
    "Purchase and sale is drafted",
    "I'll write an addendum for the extension",
    "Counter paperwork is attached",
    "You'd need a buyer agency agreement with me first",
    "I'd need a buyer agency contract with you",
    "Need a POF before I present it",
    "Can you get me a lender letter?",
    "Please send your lender's contact info",
    "Where do you want to wire the earnest money?",
    "EM is due in 3 days",
    "Escrow instructions came through, wiring info is in there",
    "We opened escrow with Chicago Title",
    "Form 35 needs your initials",
    "The HOA resale certificate expires Friday",
  ]) {
    const flags = paperHoldFlags({ reply, inbound });
    assert.equal(flags.length, 1, inbound);
    assert.match(flags[0], /their text is about/, inbound);
  }
});

test("the texts they sent since our last one count as much as the newest", () => {
  const flags = paperHoldFlags({ reply: "On it now!", inbound: "Thanks", theirLatest: "Those docs expire today!\nThanks" });
  assert.equal(flags.length, 1);
  assert.match(flags[0], /their text is about documents/);
  assert.deepEqual(paperHoldFlags({ reply: "Sounds good.", inbound: "Thanks", theirLatest: "Seller says no to 400\nThanks" }), []);
});

test("a house under contract, someone else's signed offer, a lease or a listing agreement doesn't hold the reply", () => {
  const reply = "Congrats. Have anything else that needs work or would be a good flip?";
  for (const inbound of [
    "It's already under contract",
    "It does need work but is under contract and pending at this point",
    "It's well under contract and moving close to close",
    "It went into contract last week",
    "We have a signed around offer in hand. Thank you for your interest",
    "No, Tenant agreement signed for a year.",
    "Asking 650, please don't bother the sellers. We do have a signed listing agreement in case this does not work.",
    "The title company I work with wants to meet buyers in person first. Coffee?",
    "If you want a buyers rep for yourself I can refer one",
    "Are you working with a Buyer-Broker?",
    "Send us an offer",
    "I'll get it written up",
    // The write-up terms, which the bot answers itself (WRITE-UP TERMS).
    "Want to make sure before we write anything up\n71k\nEarnest?\nInspection?",
    "How much earnest would you put down?",
  ]) assert.deepEqual(paperHoldFlags({ reply, inbound }), [], inbound);
});
