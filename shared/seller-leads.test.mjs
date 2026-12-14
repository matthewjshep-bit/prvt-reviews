import test from "node:test";
import assert from "node:assert/strict";
import { readSellerReply, foldSellers, sellerMark, sellersByStage, lastMark } from "./seller-leads.js";

const reads = (want, texts) => { for (const t of texts) assert.equal(readSellerReply(t), want, t); };

test("an owner who asks what we'd pay reads as asking about price, not as a no", () => {
  reads("price", ["Please text me an offer.", "Make me an offer", "Maybe, depends on the price", "What's your number?", "How much?", "That is a large range", "Could you be more specific?",
    "It's worth at least 2.4M", "Not interested at that price", "I'd need $3 million", "Everything is for sale at the right price"]);
});
test("an owner open to a talk reads as open, and a later reads as later", () => {
  reads("interested", ["Yes", "Maybe, call me", "Sure, let's talk", "We might be interested", "I would consider it"]);
  reads("later", ["Not right now", "Maybe next year", "Try me in a few months"]);
});
test("a no, a stop, a wrong person and a phone in a car are never leads", () => {
  reads("no", ["No", "Nope", "No, thank you.", "Not interested", "I'm not selling", "It's not for sale, quit wasting my time", "Stop", "Please remove me from the list", "Do not text me again", "gtfo"]);
  reads("wrong", ["Wrong number", "Wrong person, sorry", "This isn't Robin", "There's no Robin here", "I rent the place", "I don't own that house"]);
  reads("auto", ["I'm driving - sent from my car"]);
  reads("unclear", ["", "Thank you", "Who is this?"]);
});

const at = (m) => new Date(Date.UTC(2026, 11, 14, 12, m)).toISOString();
const reply = (contactId, m, read, address = "4 Fern Way, Bellevue") => ({ contactId, type: "lot_owner_replied", at: at(m), address, data: { read } });
const mark = (contactId, m, data) => ({ contactId, type: "lot_owner_stage", at: at(m), data });

test("a thank-you after 'send me an offer' leaves them a lead who asked for a price", () => {
  const { leads } = foldSellers([reply("a", 2, "unclear"), reply("a", 1, "price")]);
  assert.deepEqual(leads.map((l) => [l.contactId, l.read, l.stage, l.street, l.replies]), [["a", "price", "new", "4 Fern Way", 2]]);
});
test("an owner who said no, or only something unclear, isn't on the board", () => {
  assert.equal(foldSellers([reply("a", 1, "no"), reply("b", 1, "unclear"), reply("c", 1, "price"), reply("c", 2, "no")]).leads.length, 0);
});
test("Matt's stage, number and day stand until the owner answers", () => {
  const given = [reply("a", 1, "price"), mark("a", 2, { stage: "offered", price: 1300000, followUpOn: "2026-12-18", note: "wants 30 days" })];
  const l = foldSellers(given).leads[0];
  assert.deepEqual([l.stage, l.price, l.followUpOn, l.note], ["offered", 1300000, "2026-12-18", "wants 30 days"]);
  assert.equal(foldSellers([...given, reply("a", 3, "price")]).leads[0].stage, "offered", "a question back doesn't undo the number given");
  assert.equal(foldSellers([...given, reply("a", 3, "no")]).leads.length, 0, "their no takes them off");
});
test("an owner Matt closed comes back when they write with interest, and stays closed otherwise", () => {
  const closed = [reply("a", 1, "interested"), mark("a", 2, { stage: "closed" })];
  assert.equal(foldSellers(closed).leads.length, 0);
  assert.ok(foldSellers(closed).marked.has("a"));
  assert.equal(foldSellers([...closed, reply("a", 3, "unclear")]).leads.length, 0);
  assert.equal(foldSellers([...closed, reply("a", 3, "price")]).leads[0].stage, "new");
});
test("saving a note keeps the number already saved, and a bad value is refused", () => {
  const prev = sellerMark({ stage: "offered", price: "$1,250,000" }).mark;
  assert.deepEqual(sellerMark({ note: " call Friday " }, prev).mark, { stage: "offered", price: 1250000, followUpOn: null, note: "call Friday" });
  assert.equal(sellerMark({ price: "" }, prev).mark.price, null);
  for (const bad of [{ stage: "won" }, { price: "lots" }, { price: -5 }, { followUpOn: "Friday" }, { followUpOn: "2026-02-31" }]) assert.equal(sellerMark(bad).ok, false, JSON.stringify(bad));
  assert.equal(lastMark([mark("a", 1, { stage: "new" }), mark("a", 2, { stage: "later" })]).stage, "later");
});
test("owners due a follow-up come first in their group", () => {
  const { leads } = foldSellers([reply("a", 5, "price"), reply("b", 1, "price"), mark("b", 2, { stage: "new", followUpOn: "2026-12-14" })]);
  assert.deepEqual(sellersByStage(leads, "2026-12-14").find((g) => g.key === "new").rows.map((r) => r.contactId), ["b", "a"]);
});
