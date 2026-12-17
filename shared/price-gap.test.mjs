// price-gap.test.mjs — the parts of a price gap, kept apart.
import test from "node:test";
import assert from "node:assert/strict";
import { priceGap, gapSummary, pairOf } from "./price-gap.js";

test("the same house at the same worth, with a heavier rehab and a lower line, is not an ARV error", () => {
  const matt = { arv: 1000000, rehab: 100000, number: 620000 };      // 75%, less a 30k fee
  const machine = { arv: 1000000, rehab: 160000, number: 510000 };   // 70%, less a 30k fee
  const g = priceGap({ machine, matt });
  assert.equal(g.arv, 0);
  assert.equal(g.rehab, -60000);
  assert.equal(g.policy, -50000, "five points of line is our choice, not a valuation");
  assert.equal(g.gap, g.arv + g.rehab + g.policy);
});

test("an ARV that runs high shows as valuation even when the two numbers match", () => {
  const g = priceGap({ machine: { arv: 900000, rehab: 100000, number: 500000 }, matt: { arv: 800000, rehab: 100000, number: 500000 } });
  assert.equal(g.gap, 0);
  assert.equal(g.arv, 70000);
  assert.equal(g.policy, -70000, "hidden by what we left on the table");
});

test("a figure he left as the machine had it is counted apart, never as agreement", () => {
  const s = gapSummary([
    { machine: { arv: 700000, rehab: 90000, number: 370000 }, matt: { arv: 700000, rehab: 90000, number: 370000 } },
    { machine: { arv: 800000, rehab: 50000, number: 480000 }, matt: { arv: 640000, rehab: 100000, number: 320000 } },
    { machine: { arv: 800000, rehab: 50000, number: 480000 }, matt: { arv: 0, rehab: 0, number: 320000 } },
    { machine: { arv: 750000, rehab: 8000050000075500, number: 400000 }, matt: { arv: 750000, rehab: 60000, number: 400000 } },
  ]);
  assert.equal(s.n, 2);
  assert.equal(s.skipped, 2, "no ARV, and a typo of a rehab, are not evidence");
  assert.deepEqual(s.same, { arv: 1, rehab: 1, both: 1 });
  assert.equal(s.arv.n, 1);
  assert.equal(s.arv.off, 0.25, "the one he changed: 25% high, not a 12% average with the one he didn't");
  assert.equal(s.rehab.low, 1);
});

test("an offer row gives up the machine's read and his: from the engine, or from the first hand revision", () => {
  const hand = { autoUnderwrite: {}, cashAmount: 471250, calc: { inputs: { arv: 775000, repairs: 90000 } }, revisions: [{ by: "you", from: 575000, to: 471250, arv: [900000, 775000], repairs: [80000, 90000] }] };
  assert.deepEqual(pairOf(hand), { by: "old", grade: "", machine: { arv: 900000, rehab: 80000, number: 575000 }, matt: { arv: 775000, rehab: 90000, number: 471250 } });
  const engine = { autoUnderwrite: {}, approved: { by: "publish" }, cashAmount: 500000, calc: { inputs: { arv: 816000, repairs: 100000 } }, snapshot: { engine: { grade: "B", arv: 716000, rehab: 86500, open: 384750, gradeB: { open: 346250 } } } };
  assert.equal(pairOf(engine).by, "engine");
  assert.equal(pairOf(engine).machine.number, 346250);
  assert.equal(pairOf({ ...engine, approved: null }), null, "nobody stood behind it");
  assert.equal(pairOf({ ...engine, autoUnderwrite: null }), null);
});
