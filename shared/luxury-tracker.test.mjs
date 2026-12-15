// luxury-tracker.test.mjs — the Luxury page's seller and builder stages
// (Matt, 2026-12-14). Names and streets are made up.

import test from "node:test";
import assert from "node:assert/strict";
import { BUILDER_IN_PLAY, normalizeTrackerEntry, sellerRows, filterByStage, orderSellers, stageCounts, SELLER_STAGES, BUILDER_STAGES } from "./luxury-tracker.js";

test("a seller can be marked talk to them or interested; anything else is refused", () => {
  assert.equal(normalizeTrackerEntry("seller", "c1", { stage: "talk" }).stage, "talk");
  assert.equal(normalizeTrackerEntry("seller", "c1", { stage: "interested" }).stage, "interested");
  assert.throws(() => normalizeTrackerEntry("seller", "c1", { stage: "sent" }), /unknown seller stage/);
  assert.throws(() => normalizeTrackerEntry("buyer", "c1", { stage: "new" }), /side/);
  assert.throws(() => normalizeTrackerEntry("seller", " ", { stage: "new" }), /key/);
});

test("a builder's stages are about the disposition", () => {
  assert.deepEqual(BUILDER_STAGES.map((s) => s.label),
    ["Not contacted", "Reach out", "Talking", "Wants lots", "Sent a lot", "Working a deal", "Bought from us", "Not a fit"]);
  assert.equal(normalizeTrackerEntry("builder", "entity:cedar homes", { stage: "sent" }).stage, "sent");
  assert.throws(() => normalizeTrackerEntry("builder", "b1", { stage: "talk" }));
});

test("the note is one trimmed line and the label keeps only a name and a street", () => {
  const e = normalizeTrackerEntry("seller", "c1", { stage: "talk", note: "  call  after\n5pm ".padEnd(900, "x"),
    label: { name: "Pat Owner", street: "3 Cedar Ct", phone: "555" } });
  assert.ok(e.note.startsWith("call after 5pm"));
  assert.equal(e.note.length, 500);
  assert.deepEqual(e.label, { name: "Pat Owner", street: "3 Cedar Ct" });
});

test("owners who answered, offers and saved stages make one row per seller", () => {
  const rows = sellerRows({
    owners: [{ contactId: "c1", name: "Pat Owner", street: "3 Cedar Ct", at: "2026-12-10T10:00:00Z", replies: 2, said: { kind: "call" } }],
    offers: [
      { id: "o1", contactId: "c2", contactName: "Lee Seller", address: "9 Fir Ln, Medina, WA", status: "sent", cashAmount: 2400000, statusAt: "2026-12-08T00:00:00Z" },
      { id: "o2", contactId: "c1", address: "3 Cedar Ct, Medina, WA", status: "draft", createdAt: "2026-12-11T00:00:00Z" },
    ],
    tracker: [{ key: "c3", stage: "later", note: "spring", label: { name: "Old Reply", street: "1 Elm" }, updatedAt: "2026-11-01T00:00:00Z" }],
  });
  const by = Object.fromEntries(rows.map((r) => [r.key, r]));
  assert.equal(by.c1.stage, "new", "an owner who answered with only a draft is a new reply");
  assert.equal(by.c1.offers.length, 1);
  assert.equal(by.c1.at, "2026-12-11T00:00:00Z");
  assert.equal(by.c2.stage, "offer", "a sent offer reads offer out until Matt picks a stage");
  assert.equal(by.c2.street, "9 Fir Ln");
  assert.deepEqual([by.c3.name, by.c3.stage, by.c3.note], ["Old Reply", "later", "spring"],
    "a seller who fell off the answered list stays, by the name saved with the stage");
});

test("before a stage is picked, an accepted offer is under contract and a seller whose every offer died is closed", () => {
  const by = Object.fromEntries(sellerRows({
    owners: [{ contactId: "c9", at: "2026-12-10T00:00:00Z" }],
    offers: [
      { id: "1", contactId: "c1", status: "accepted" },
      { id: "2", contactId: "c2", status: "we_passed" }, { id: "3", contactId: "c2", status: "passed" },
      { id: "4", contactId: "c9", status: "passed" },
      { id: "5", contactId: "c4", status: "sent", retired: true },
    ],
  }).map((r) => [r.key, r.stage]));
  assert.deepEqual(by, { c9: "new", c1: "contract", c2: "dead", c4: "dead" },
    "an owner who answered after a pass is a new reply again");
});

test("a stage Matt picked wins over what the offers say", () => {
  const [r] = sellerRows({ offers: [{ id: "o1", contactId: "c2", status: "sent" }], tracker: [{ key: "c2", stage: "dead" }] });
  assert.equal(r.stage, "dead");
});

test("the list hides closed-out sellers by default and puts new replies first", () => {
  const rows = [
    { key: "a", stage: "interested", at: "2026-12-12" },
    { key: "b", stage: "new", at: "2026-12-01" },
    { key: "c", stage: "dead", at: "2026-12-13" },
    { key: "d", stage: "new", at: "2026-12-09" },
  ];
  assert.deepEqual(orderSellers(filterByStage("seller", rows)).map((r) => r.key), ["d", "b", "a"]);
  assert.deepEqual(filterByStage("seller", rows, "dead").map((r) => r.key), ["c"]);
  assert.equal(filterByStage("seller", rows, "all").length, 4);
  const counts = stageCounts("seller", rows);
  assert.deepEqual([counts.all, counts.open, counts.new, counts.dead, counts.talk], [4, 3, 2, 1, 0]);
  assert.equal(SELLER_STAGES[0].key, "new");
});

test("builders we're working the disposition with are the ones in play", () => {
  const rows = ["new", "reach", "talking", "sent", "working", "bought", "pass"].map((stage, i) => ({ key: "b" + i, stage }));
  assert.deepEqual(filterByStage("builder", rows, "inplay").map((r) => r.stage), ["talking", "sent", "working", "bought"]);
  assert.equal(filterByStage("builder", rows).length, 6, "Not a fit is hidden by default");
  assert.equal(stageCounts("builder", rows).inplay, 4);
  assert.ok(!BUILDER_IN_PLAY.has("reach"));
});
