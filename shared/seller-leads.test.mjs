import test from "node:test";
import assert from "node:assert/strict";
import { readSellerReply, foldSellers, sellerMark, sellersByStage, lastMark, linkedOffer, sellerBook, sellersWaiting, SELLER_STAGES } from "./seller-leads.js";

const reads = (want, texts) => { for (const t of texts) assert.equal(readSellerReply(t), want, t); };

test("an owner who asks what we'd pay reads as asking about price, not as a no", () => {
  reads("price", ["Please text me an offer.", "Make me an offer", "Maybe, depends on the price", "What's your number?", "How much?", "That is a large range", "Could you be more specific?",
    "It's worth at least 2.4M", "Not interested at that price", "I'd need $3 million", "Everything is for sale at the right price"]);
});
test("an owner open to a talk reads as open, and a later reads as later", () => {
  reads("interested", ["Yes", "Maybe, call me", "Sure, let's talk", "We might be interested", "I would consider it"]);
  reads("later", ["Not right now", "Maybe next year", "Try me in a few months"]);
});
test("a no with a price in it is a lead: the best owners answer that way", () => {
  reads("price", ["Not looking to sell, but if the price is right we could talk", "Not for sale. I'd consider 5 million cash", "We'd only consider an above market offer", "What price?",
    "Not interested unless there were an offer I couldn't refuse", "No number in mind, will move if the offer is attractive"]);
});
test("an owner who wants a call, or can't keep the house, is a lead", () => {
  reads("interested", ["Give me a ring at the house", "Oh yes please, I can't afford it any more", "I wanted to discuss possibly selling my house", "Ok let me know"]);
  reads("later", ["Maybe in 10 years", "I will be selling in 2029, check back"]);
});
test("a no, a stop, a wrong person and a phone in a car are never leads", () => {
  reads("no", ["No", "Nope", "Nope, still have projects here, thanks", "Not at all interested", "No plans for that", "No, thank you.", "Not interested", "I'm not selling", "It's not for sale, quit wasting my time", "Stop", "Please remove me from the list", "Do not text me again", "Don't ever text me again", "gtfo"]);
  reads("wrong", ["Wrong number", "Wrong #", "Wrong person, sorry", "This isn't Robin", "No, and I'm not Robin", "Not my property", "I don't know anyone named Robin", "There's no Robin here", "I rent the place", "I don't own that house"]);
  reads("auto", ["I'm driving - sent from my car"]);
  reads("unclear", ["", "Thank you", "Who is this?"]);
});

const at = (m) => new Date(Date.UTC(2026, 11, 14, 12, m)).toISOString();
const reply = (contactId, m, read, address = "4 Fern Way, Bellevue") => ({ contactId, type: "lot_owner_replied", at: at(m), address, data: { read } });
const mark = (contactId, m, data) => ({ contactId, type: "lot_owner_stage", at: at(m), data });

test("a seller added by hand needs a name, a phone or an address, and a whole phone number", async () => {
  const { sellerEntry } = await import("./seller-leads.js");
  const r = sellerEntry({ name: "  Robin  Sample Lee ", phone: "(206) 555-0142", address: "4 Fern Way, Medina, WA", stage: "talk", note: "met at the open house" });
  assert.deepEqual(r.entry, { contactId: "", name: "Robin Sample Lee", firstName: "Robin", lastName: "Sample Lee", phone: "+12065550142", address: "4 Fern Way, Medina, WA",
    patch: { stage: "talk", note: "met at the open house" } });
  assert.deepEqual(sellerEntry({ address: "4 Fern Way" }).entry.patch, { stage: "new" }, "just the house is enough");
  assert.equal(sellerEntry({ phone: "1-206-555-0142" }).entry.phone, "+12065550142");
  for (const bad of [{}, { note: "x" }, { name: "Robin", phone: "555-0142" }, { name: "Robin", stage: "won" }, { name: "Robin", stage: "closed" }]) assert.equal(sellerEntry(bad).ok, false, JSON.stringify(bad));
});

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

test("the sellers page has one set of stages, and the old saved ones still read", () => {
  assert.deepEqual(SELLER_STAGES.map((s) => s.label), ["Talk to them", "Needs our offer", "Offer out", "Under contract", "Follow up later", "Not a lead"]);
  for (const stage of ["talk", "new", "offered", "contract", "later", "closed"]) assert.equal(sellerMark({ stage }).ok, true, stage);
});

test("the day our number went to a seller is the save that first carried it", () => {
  const mark = (at, data) => ({ contactId: "c1", type: "lot_owner_stage", at, data });
  const { leads } = foldSellers([
    mark("2026-12-01T10:00:00Z", { stage: "new" }),
    mark("2026-12-03T10:00:00Z", { stage: "offered", price: 2250000 }),
    mark("2026-12-09T10:00:00Z", { stage: "offered", price: 2250000, note: "wants a 1031" }),
  ]);
  assert.deepEqual([leads[0].price, leads[0].priceAt], [2250000, "2026-12-03T10:00:00Z"]);
});

test("a seller's written offer is tied to their row: the live priced one, else the draft to finish", () => {
  const draft = { id: "d", contactId: "c1", status: "draft", createdAt: "2026-12-10" };
  const sent = { id: "s", contactId: "c1", status: "sent", cashAmount: 2100000, statusAt: "2026-12-08" };
  const dead = { id: "x", contactId: "c1", status: "we_passed", cashAmount: 1, statusAt: "2026-12-12" };
  assert.equal(linkedOffer([draft, sent, dead]).id, "s");
  assert.equal(linkedOffer([draft, dead]).id, "d");
  assert.equal(linkedOffer([dead, { ...sent, retired: true }]).id, "x", "the passed offer on their house still links: the editor would land on it anyway");
  assert.equal(linkedOffer([{ ...sent, retired: true }]), null);
});

test("a seller who only has a written offer out is listed as offer out, with the day it went", () => {
  const rows = sellerBook({
    leads: [{ contactId: "c1", stage: "new", name: "Robin Sample" }],
    offers: [
      { id: "a", contactId: "c1", status: "draft" },
      { id: "b", contactId: "c2", contactName: "Lee Sample", address: "9 Fir Ln, Medina, WA", status: "sent", cashAmount: 2400000, statusAt: "2026-12-08" },
      { id: "c", contactId: "c3", status: "draft" },
      { id: "d", contactId: "c4", status: "accepted", cashAmount: 3000000 },
      { id: "e", contactId: "c5", status: "passed", cashAmount: 1000000 },
    ],
  });
  assert.deepEqual(rows.map((r) => [r.contactId, r.stage, r.offer?.id]), [["c1", "new", "a"], ["c2", "offered", "b"], ["c4", "contract", "d"]]);
  assert.deepEqual([rows[1].street, rows[1].price, rows[1].priceAt], ["9 Fir Ln", 2400000, "2026-12-08"]);
});

test("an offer the page didn't load still links when the broker sent it with the seller", () => {
  const [r] = sellerBook({ leads: [{ contactId: "c1", stage: "new", offer: { id: "old", status: "we_passed" } }], offers: [] });
  assert.equal(r.offer.id, "old");
});

// The Luxury pill read 48 when 8 needed something: it counted everyone who
// had answered, the ones who said no included.
test("the Luxury count is the sellers who need something, each once, not everyone who answered", () => {
  const lead = (stage, followUpOn = null) => ({ contactId: stage, stage, followUpOn });
  const leads = [lead("talk"), lead("new"), lead("new", "2026-12-01"), lead("offered"), lead("offered", "2026-12-16"), lead("offered", "2026-12-17"), lead("later", "2026-12-10"), lead("contract")];
  assert.equal(sellersWaiting(leads, "2026-12-16"), 5);
  assert.equal(sellersWaiting([], "2026-12-16"), 0);
  assert.equal(sellersWaiting(), 0);
});

test("someone marked not a lead is never counted as waiting, whatever day was set on them", () => {
  assert.equal(sellersWaiting([{ contactId: "x", stage: "closed", followUpOn: "2026-12-01" }], "2026-12-16"), 0);
});
