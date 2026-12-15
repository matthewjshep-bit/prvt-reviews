// luxury-tracker.test.mjs — the Luxury Builders page's disposition stages
// (Matt, 2026-12-14; sellers moved to shared/seller-leads.js 2026-12-15).
// Names are made up.

import test from "node:test";
import assert from "node:assert/strict";
import { BUILDER_IN_PLAY, BUILDER_STAGES, normalizeTrackerEntry, filterByStage, orderBuilders, stageCounts } from "./luxury-tracker.js";

test("a builder's stages are about the disposition; anything else is refused", () => {
  assert.deepEqual(BUILDER_STAGES.map((s) => s.label),
    ["Not contacted", "Reach out", "Talking", "Wants lots", "Sent a lot", "Working a deal", "Bought from us", "Not a fit"]);
  assert.equal(normalizeTrackerEntry("builder", "entity:cedar homes", { stage: "sent" }).stage, "sent");
  assert.throws(() => normalizeTrackerEntry("builder", "b1", { stage: "talk" }), /unknown builder stage/);
  assert.throws(() => normalizeTrackerEntry("seller", "c1", { stage: "new" }), /side/);
  assert.throws(() => normalizeTrackerEntry("builder", " ", { stage: "new" }), /key/);
});

test("the note is one trimmed line and the label keeps only a name and a place", () => {
  const e = normalizeTrackerEntry("builder", "b1", { stage: "reach", note: "  call  after\n5pm ".padEnd(900, "x"),
    label: { name: "Cedar Homes", street: "Medina", phone: "555" } });
  assert.ok(e.note.startsWith("call after 5pm"));
  assert.equal(e.note.length, 500);
  assert.deepEqual(e.label, { name: "Cedar Homes", street: "Medina" });
});

test("builders we're working the disposition with are the ones in play, and they list first", () => {
  const rows = ["new", "reach", "talking", "sent", "working", "bought", "pass"].map((stage, i) => ({ key: "b" + i, stage }));
  assert.deepEqual(filterByStage("builder", rows, "inplay").map((r) => r.stage), ["talking", "sent", "working", "bought"]);
  assert.equal(filterByStage("builder", rows).length, 6, "Not a fit is hidden by default");
  assert.equal(stageCounts("builder", rows).inplay, 4);
  assert.ok(!BUILDER_IN_PLAY.has("reach"));
  assert.deepEqual(orderBuilders(rows).map((r) => r.stage), ["bought", "working", "sent", "talking", "reach", "new", "pass"]);
});
