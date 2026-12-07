// price-engine.test.mjs — the offer engine v2 prices once, honestly, and says how sure it is.

import test from "node:test";
import assert from "node:assert/strict";
import { priceHouse, triageOf, killersOf, normalizePricingV2, PRICING_V2_DEFAULTS, gradeBOpen } from "./price-engine.js";
import { rehabFloor, MIN_REHAB, REHAB_FLOOR_BY_ERA, UNKNOWN_ERA_PSF, HEAVY_PER_SQFT } from "./rehab-floor.js";
import { GUT_PER_SQFT } from "./rehab-catalog.js";
import { effectiveSettings } from "./offer-calc.js";
import { KC_FLIP_RATIOS } from "./kc-flip-ratios.js";

// A clean single-family read: Bricked sure, three renovated comps, a condition grade.
const BRICKED = { arv: 640000, arvConfidence: 0.9, asIs: 455000, condition: 3, comps: [
  { use: "arv", renovationScore: 0.86 }, { use: "arv", renovationScore: 0.8 }, { use: "arv", renovated: true }] };
const HOUSE = { list: 525000, sqft: 1500, yearBuilt: 1961, homeType: "SINGLE_FAMILY", lotSqft: 7200, zip: "98203", bricked: BRICKED };

test("every switch ships off, and a saved partial is filled, never trusted", () => {
  const d = normalizePricingV2(undefined);
  for (const k of ["shadow", "liveA", "walkaway", "reads", "autoCalibrate"]) assert.equal(d[k], false, k);
  assert.equal(d.maoPct, 70);
  assert.equal(d.minFee, 15000, "Matt, 2026-11-04: the least fee the machine may settle for");
  assert.equal(d.targetFee, 30000);
  assert.equal(normalizePricingV2({ maoPct: 99, shadow: "yes", minFee: 40000 }).maoPct, 70, "out of range reads as the default");
  assert.equal(normalizePricingV2({ shadow: "yes" }).shadow, false, "only a real true turns a switch on");
  assert.equal(normalizePricingV2({ minFee: 40000 }).minFee, 30000, "the minimum fee never tops the target");
  assert.equal(effectiveSettings({}).pricingV2.shadow, false);
  assert.equal(effectiveSettings({ pricingV2: { shadow: true } }).pricingV2.maoPct, PRICING_V2_DEFAULTS.maoPct);
});

// Matt, 2026-11-10: "every house the engine can price gets a number"; the less sure it is, the
// lower it opens. Grade B ships off, runs a week in the shadow, then goes live.
test("grade B ships off, opens 10% lower by default, and the 10% is a setting from 0 to 25", () => {
  const d = normalizePricingV2(undefined);
  assert.equal(d.liveB, "off");
  assert.equal(d.gradeBOpenPct, 10);
  assert.equal(PRICING_V2_DEFAULTS.liveB, "off");
  assert.equal(normalizePricingV2({ liveB: "shadow" }).liveB, "shadow");
  assert.equal(normalizePricingV2({ liveB: "live" }).liveB, "live");
  for (const v of [true, "on", "LIVE", 1, null]) assert.equal(normalizePricingV2({ liveB: v }).liveB, "off", `${v} is not a mode`);
  assert.equal(normalizePricingV2({ gradeBOpenPct: 0 }).gradeBOpenPct, 0);
  assert.equal(normalizePricingV2({ gradeBOpenPct: "25" }).gradeBOpenPct, 25);
  assert.equal(normalizePricingV2({ gradeBOpenPct: 30 }).gradeBOpenPct, 10, "out of range reads as the default");
  assert.equal(normalizePricingV2({ gradeBOpenPct: -5 }).gradeBOpenPct, 10);
  assert.equal(effectiveSettings({ pricingV2: { liveB: "shadow", gradeBOpenPct: 15 } }).pricingV2.liveB, "shadow", "kept on save");
  assert.equal(effectiveSettings({ pricingV2: { liveB: "shadow", gradeBOpenPct: 15 } }).pricingV2.gradeBOpenPct, 15);
});

test("a grade-B house opens the engine's open less the setting's %, to the $250, and nothing else does", () => {
  const b = priceHouse({ ...HOUSE, comps: { arv: 571000, n: 5 } });
  assert.equal(b.grade, "B");
  assert.equal(gradeBOpen(b), Math.round((b.open * 0.9) / 250) * 250);
  assert.ok(gradeBOpen(b) < b.open && gradeBOpen(b) < b.walkAway);
  assert.equal(gradeBOpen(b, { gradeBOpenPct: 20 }), Math.round((b.open * 0.8) / 250) * 250);
  assert.equal(gradeBOpen(b, { gradeBOpenPct: 0 }), b.open, "0% opens at the engine's own number");
  assert.equal(gradeBOpen({ ...b, open: 310100 }), 279000, "279,090 to the $250");
  assert.equal(gradeBOpen(priceHouse(HOUSE)), 0, "grade A opens at its own number");
  assert.equal(gradeBOpen({ grade: "C", open: 300000 }), 0);
  assert.equal(gradeBOpen({ grade: "B", open: 0 }), 0);
  assert.equal(gradeBOpen(null), 0);
});

test("a sure read prices at 70% of ARV less rehab, opens with the $30k fee and walks away at $15k", () => {
  const r = priceHouse(HOUSE);
  assert.equal(r.grade, "A", r.reasons.join(" | "));
  assert.equal(r.rehab, 108000, "1961 house: $72 a foot × 1,500 (the 2026-11-10 floor)");
  assert.equal(r.investorPrice, 0.7 * 640000 - 108000);
  assert.equal(r.walkAway, 325000, "investor price − $15k, to the nearest $250");
  assert.equal(r.open, 310000, "open is the walk-away less the fee room");
  assert.equal(r.walkAway - r.open, 15000);
  assert.equal(r.triage, "no_fit", "325k against a 525k list is 62%");
  assert.equal(r.spread, 0.619);
});

test("the walk-away never tops 90% of list", () => {
  const r = priceHouse({ ...HOUSE, list: 300000 });
  assert.equal(r.walkAway, 270000);
  assert.ok(r.open <= r.walkAway);
  assert.ok(r.reasons.some((x) => /capped at 90% of the 300k list/.test(x)));
});

test("two ARVs 12% apart are grade B, not quietly the lower", () => {
  const r = priceHouse({ ...HOUSE, comps: { arv: 571000, n: 5 } });
  assert.equal(r.grade, "B");
  assert.deepEqual(r.misses, ["arv"]);
  assert.ok(r.reasons.some((x) => /ARV reads disagree: Bricked 640k vs our comps 571k \(12% apart\)/.test(x)));
  const agree = priceHouse({ ...HOUSE, comps: { arv: 610000, n: 5 } });
  assert.equal(agree.grade, "A");
  assert.equal(agree.arv, 640000, "Bricked's ARV when they agree");
});

test("Bricked alone is sure only at 85% with three renovated comps", () => {
  assert.equal(priceHouse({ ...HOUSE, bricked: { ...BRICKED, arvConfidence: 0.8 } }).grade, "B");
  assert.equal(priceHouse({ ...HOUSE, bricked: { ...BRICKED, comps: BRICKED.comps.slice(0, 2) } }).grade, "B");
});

test("a house nobody described and nothing graded is not sure of its rehab", () => {
  const r = priceHouse({ ...HOUSE, bricked: { ...BRICKED, condition: null } });
  assert.deepEqual(r.misses, ["rehab"]);
  assert.equal(r.grade, "B");
  const both = priceHouse({ ...HOUSE, bricked: { ...BRICKED, condition: null, arvConfidence: 0.7 } });
  assert.equal(both.grade, "C", "two misses");
});

test("a 1924 house nobody described still carries $91 a foot", () => {
  const f = rehabFloor({ sqft: 1780, yearBuilt: 1924 });
  assert.equal(f.floor, 162000);
  assert.equal(f.tier, "age");
  assert.equal(rehabFloor({ sqft: 700, yearBuilt: 2005 }).floor, MIN_REHAB, "never under the 60k ballpark");
  assert.equal(rehabFloor({ sqft: 0 }).floor, MIN_REHAB, "no size: the ballpark");
});

// Matt, 2026-11-10 (decision 11): against what buyers paid, our rehab ran 34% low and the age floor
// sat 43% under them on 5 of 5 deals. His medians × 1.3; the ballpark, heavy and gut tiers stay.
test("the rehab floor is Matt's medians times 1.3: 91, 72, 72 and 46 a foot, 72 with no year, never under 60k", () => {
  assert.deepEqual(REHAB_FLOOR_BY_ERA.map((e) => [e.key, e.psf]), [["pre1950", 91], ["y1950", 72], ["y1980", 72], ["y2000", 46]]);
  assert.equal(UNKNOWN_ERA_PSF, 72);
  assert.equal(MIN_REHAB, 60000);
  // A typical 1,800 sqft house in each era.
  assert.equal(rehabFloor({ sqft: 1800, yearBuilt: 1940 }).floor, 164000, "was 126k");
  assert.equal(rehabFloor({ sqft: 1800, yearBuilt: 1965 }).floor, 129500, "was 99k");
  assert.equal(rehabFloor({ sqft: 1800, yearBuilt: 1990 }).floor, 129500, "was 99k");
  assert.equal(rehabFloor({ sqft: 1800, yearBuilt: 2005 }).floor, 83000, "was 63k");
  assert.equal(rehabFloor({ sqft: 1800 }).floor, 129500, "no year built: the middle of the table");
  assert.equal(rehabFloor({ sqft: 1000, yearBuilt: 2010 }).floor, MIN_REHAB, "46k at $46 a foot: the ballpark");
});

test("the heavy tier still sits above the age floor of every era, and the gut tier above it", () => {
  for (const e of REHAB_FLOOR_BY_ERA) assert.ok(HEAVY_PER_SQFT > e.psf, `${e.key}: heavy ${HEAVY_PER_SQFT} vs age ${e.psf}`);
  assert.ok(HEAVY_PER_SQFT > UNKNOWN_ERA_PSF);
  assert.ok(GUT_PER_SQFT > HEAVY_PER_SQFT);
  // A poor grade on a pre-1950 house prices heavy, above its age floor.
  assert.ok(rehabFloor({ sqft: 1800, yearBuilt: 1940, condition: 5 }).floor > rehabFloor({ sqft: 1800, yearBuilt: 1940 }).floor);
});

test("fire damage in the remarks prices the heavy tier; a teardown, the gut tier", () => {
  assert.equal(rehabFloor({ sqft: 1500, yearBuilt: 1990, remarks: "Fire damaged, sold as-is" }).tier, "heavy");
  assert.equal(rehabFloor({ sqft: 1500, yearBuilt: 1990, remarks: "Fire damaged, sold as-is" }).floor, 150000);
  assert.equal(rehabFloor({ sqft: 1500, yearBuilt: 1990, remarks: "no water damage, new roof" }).tier, "age", "a denial isn't distress");
  assert.equal(rehabFloor({ sqft: 1500, yearBuilt: 1990, condition: 4.2 }).tier, "heavy", "Bricked grades it C4");
  assert.equal(rehabFloor({ sqft: 1500, yearBuilt: 1990, countyCondition: 2 }).tier, "heavy", "the county calls it fair");
  assert.equal(rehabFloor({ sqft: 1500, said: "honestly it needs to go down to the studs" }).tier, "gut");
});

test("their repair figure above ours replaces ours; below leaves ours", () => {
  assert.equal(priceHouse({ ...HOUSE, theirRepairs: 120000 }).rehab, 120000);
  assert.equal(priceHouse({ ...HOUSE, theirRepairs: 30000 }).rehab, 108000);
  const scoped = priceHouse({ ...HOUSE, scope: { total: 126000, photos: 24 } });
  assert.equal(scoped.rehab, 126000, "a photo scope over the floor is the evidence");
  // Before 2026-11-09 a scope from under 8 photos was dropped (the floor here). It now raises the
  // rehab when it reads above the floor, but is not evidence (see the thin-scope test below).
  assert.equal(priceHouse({ ...HOUSE, scope: { total: 126000, photos: 5 } }).rehab, 126000, "under 8 photos still raises the rehab");
});

test("rural acreage, a park home, a short sale or someone else bidding is never grade A", () => {
  assert.equal(priceHouse({ ...HOUSE, lotSqft: 4.9 * 43560 }).grade, "C");
  assert.ok(priceHouse({ ...HOUSE, lotSqft: 4.9 * 43560 }).killers.includes("rural"));
  assert.ok(priceHouse({ ...HOUSE, remarks: "Lot rent is $954 a month" }).killers.includes("manufactured"));
  assert.ok(priceHouse({ ...HOUSE, said: "It's a short sale, bank approval needed" }).killers.includes("short_sale"));
  assert.equal(priceHouse({ ...HOUSE, said: "It's a short sale, bank approval needed" }).grade, "C");
  assert.deepEqual(killersOf({ said: "honestly the value is in the land" }), ["teardown"]);
});

test("a turnkey house is a pass, not a number", () => {
  const r = priceHouse({ ...HOUSE, bricked: { ...BRICKED, asIs: 600000 } });
  assert.equal(r.grade, "C");
  assert.equal(r.triage, "turnkey");
  assert.equal(priceHouse({ ...HOUSE, said: "It's fully remodeled, totally turnkey" }).triage, "turnkey");
});

test("triage measures the walk-away against their number, else the list", () => {
  assert.equal(triageOf({ walkAway: 475000, sellerNumber: 490000, list: 600000 }).triage, "hot");
  assert.equal(triageOf({ walkAway: 430000, sellerNumber: 490000 }).triage, "workable");
  assert.equal(triageOf({ walkAway: 360000, sellerNumber: 490000 }).triage, "long_shot");
  assert.equal(triageOf({ walkAway: 300000, sellerNumber: 490000 }).triage, "no_fit");
  assert.equal(triageOf({ walkAway: 300000, list: 400000 }).against, "the list price");
  assert.equal(triageOf({ walkAway: 300000 }).triage, "unknown");
});

test("a price over what flippers paid in a busy ZIP drops the grade; a quiet ZIP doesn't bind", () => {
  const ratios = { zips: { 98001: { n: 22, median: 0.6, p25: 0.55, p75: 0.62 }, 98010: { n: 4, median: 0.5, p25: 0.5, p75: 0.5 } } };
  const busy = priceHouse({ ...HOUSE, zip: "98001", list: 800000, bricked: { ...BRICKED, asIs: 400000 } }, {}, { ratios });
  assert.ok(!busy.misses.includes("zip"), "70% less 108k is 53% of ARV — under the ZIP's 62%, fine");
  // Lower the rehab so the price runs past what flippers paid there.
  const rich = priceHouse({ ...HOUSE, zip: "98001", list: 800000, sqft: 600 }, { maoPct: 75, minRehab: 20000 }, { ratios });
  assert.ok(rich.misses.includes("zip"), rich.reasons.join(" | "));
  const quiet = priceHouse({ ...HOUSE, zip: "98010", list: 800000, sqft: 600 }, { maoPct: 75, minRehab: 20000 }, { ratios });
  assert.ok(!quiet.misses.includes("zip"), "4 flips is not enough to bind");
  assert.ok(KC_FLIP_RATIOS.county.n > 500, "the committed King County table is there");
});

// The two deals with numbers to check against (2026-11-04 back-test).
test("a deal that closed prices under its contract, never over, and within 6% of it", () => {
  // A Snohomish closed deal: ARV 825k, 1,056 sqft, built 1971; contract 515k. On the 2026-11-04 floor
  // the $60k ballpark carried it and it walked away 2.4% under; the 2026-11-10 floor ($72 a foot,
  // 76k) walks away 5.5% under. The higher floor costs a closed deal a little reach, never puts it over.
  const r = priceHouse({ list: 0, sqft: 1056, yearBuilt: 1971, homeType: "SINGLE_FAMILY", bricked: { arv: 825000, arvConfidence: 0.9, condition: 3, comps: BRICKED.comps } });
  const miss = (r.walkAway - 515000) / 515000;
  assert.ok(miss <= 0 && miss >= -0.06, `walk-away ${r.walkAway} vs contract 515k (${Math.round(miss * 100)}%)`);
});

test("a gut job that died prices well under what we signed", () => {
  // 3831 Bagley Ave N: ARV 1.161M, 1,780 sqft, built 1924, "all lath and plaster"; signed at 740k, dead day 7.
  const r = priceHouse({ list: 0, sqft: 1780, yearBuilt: 1924, homeType: "SINGLE_FAMILY", said: "perhaps a tear down, it's all lath and plaster",
    bricked: { arv: 1161000, arvConfidence: 0.9, comps: BRICKED.comps } });
  assert.equal(r.rehabTier, "gut");
  assert.ok(r.walkAway <= 740000 * 0.9, `walk-away ${r.walkAway}`);
  assert.equal(r.grade, "C", "a teardown is never the machine's to send");
});

test("a rent read as the list price never caps the walk-away at a few thousand dollars", () => {
  const v = priceHouse({ list: 2900, sqft: 1220, yearBuilt: 1967, comps: { arv: 542000, n: 4 }, scope: { total: 67000, photos: 30 } }, {});
  assert.ok(v.walkAway > 200000, `walk-away ${v.walkAway}`);
  assert.equal(v.triage, "unknown", "nothing real to measure against");
  assert.ok(v.reasons.some((r) => /2,900 isn't a sale price/.test(r)), v.reasons.join(" | "));
});

/* ---------- Matt's seller cap and what the engine can't know (audit, 2026-11-09) ---------- */

// An invented house: Bricked sure at 850k, a 1961 house of 1,500 sqft (108k floor), listed at 520k.
const RICH = { ...HOUSE, list: 520000, bricked: { ...BRICKED, arv: 850000 } };

test("the machine never opens above the seller's own number", () => {
  const r = priceHouse({ ...RICH, sellerNumber: 450000 });
  assert.ok(r.open <= 450000, `open ${r.open}`);
  assert.ok(r.walkAway <= 450000, `walk-away ${r.walkAway}`);
  // Under the 10% line it is only a cap: their number is the most we'd go, and the grade holds.
  const near = priceHouse({ ...RICH, sellerNumber: 440000 });
  assert.equal(near.walkAway, 440000, "472k uncapped, down to their 440k");
  assert.equal(near.open, 440000, "offering exactly their number leaves no room: Matt's rule");
  assert.equal(near.grade, "A", near.reasons.join(" | "));
  assert.ok(near.reasons.some((x) => /capped at their 440k/.test(x)), near.reasons.join(" | "));
  assert.equal(priceHouse({ ...RICH, sellerNumber: 461100 }).walkAway, 461000, "their number, down to the $250");
  assert.equal(priceHouse(RICH).walkAway, 468000, "no number from them: the list cap as before");
});

test("a walk-away more than 10% over the seller's number holds for Matt as a likely ARV error, not a hot house", () => {
  // Off-market, ARV 700k, seller at 300k: the uncapped walk-away is 367k, 22% over theirs.
  const reads = { ...HOUSE, list: 0, bricked: { ...BRICKED, arv: 700000 }, sellerNumber: 300000 };
  const r = priceHouse(reads);
  assert.equal(r.triage, "over_theirs", "never 'hot'");
  assert.equal(r.overTheirs, true);
  assert.ok(r.misses.includes("arv"));
  assert.notEqual(r.grade, "A");
  assert.ok(r.reasons.some((x) => /our walk-away is 22% over their number: the ARV is likely high/.test(x)), r.reasons.join(" | "));
  assert.equal(r.walkAway, 300000, "and it never offers past their number either");
  assert.equal(r.open, 300000);
  // Half a percent over is inside the line: capped at theirs, graded as usual.
  const close = priceHouse({ ...reads, sellerNumber: 365000 });
  assert.equal(close.triage, "hot");
  assert.equal(close.grade, "A");
  assert.equal(close.walkAway, 365000);
  // The line is a setting: 0 holds any amount over, 50 lets 22% through to the cap.
  assert.equal(priceHouse({ ...reads, sellerNumber: 365000 }, { overSellerPct: 0 }).triage, "over_theirs");
  assert.equal(priceHouse(reads, { overSellerPct: 50 }).triage, "hot");
});

test("the seller's-number line is a setting: 10% by default, 0 to 50", () => {
  assert.equal(normalizePricingV2(undefined).overSellerPct, 10);
  assert.equal(normalizePricingV2({ overSellerPct: 0 }).overSellerPct, 0, "0 = any amount over holds");
  assert.equal(normalizePricingV2({ overSellerPct: "25" }).overSellerPct, 25);
  assert.equal(normalizePricingV2({ overSellerPct: 60 }).overSellerPct, 10, "out of range reads as the default");
  assert.equal(effectiveSettings({}).pricingV2.overSellerPct, 10);
});

test("a number over the list price is not a steal, it holds", () => {
  // 70% of 640k less 108k less the 15k fee is 325k, over a 300k list: the comps or the scope are off.
  const r = priceHouse({ ...HOUSE, list: 300000 });
  assert.equal(r.overList, true);
  assert.ok(r.misses.includes("arv"));
  assert.notEqual(r.grade, "A");
  assert.ok(r.reasons.some((x) => /came out above the \$300,000 list price: the comps or the scope are off, so a person should look before it goes anywhere/.test(x)), r.reasons.join(" | "));
  assert.equal(r.walkAway, 270000, "still never past 90% of the list");
  // Between 90% and 100% of the list it is only the cap, as it was.
  const capped = priceHouse({ ...HOUSE, list: 350000 });
  assert.equal(capped.overList, false);
  assert.equal(capped.walkAway, 315000);
  assert.equal(capped.grade, "A", capped.reasons.join(" | "));
});

test("an unfinished new build is not a flip", () => {
  assert.ok(killersOf({ yearBuilt: 2025, currentYear: 2026 }).includes("new_build"), "built in the last two years");
  assert.ok(!killersOf({ yearBuilt: 2023, currentYear: 2026 }).includes("new_build"));
  assert.ok(!killersOf({ yearBuilt: 2025 }).includes("new_build"), "no clock: the year alone can't say");
  for (const words of ["the builder walked away at about 80% complete", "it's new construction", "still under construction",
    "an unfinished new build", "framing is 70% done", "the builder went under last spring"]) {
    assert.ok(killersOf({ said: words }).includes("new_build"), words);
  }
  for (const words of ["unfinished basement", "new construction windows throughout", "100% complete remodel"]) {
    assert.ok(!killersOf({ remarks: words }).includes("new_build"), words);
  }
  const r = priceHouse({ ...HOUSE, yearBuilt: 2025, currentYear: 2026 });
  assert.equal(r.grade, "C");
  assert.ok(r.killers.includes("new_build"));
});

test("a house Zillow didn't type never sends itself", () => {
  const r = priceHouse({ ...HOUSE, homeType: "" });
  assert.ok(r.misses.includes("kind"));
  assert.notEqual(r.grade, "A");
  assert.ok(r.reasons.some((x) => /Zillow didn't say what kind of house this is/.test(x)), r.reasons.join(" | "));
});

test("an agent's repair figure at or under the floor is not rehab evidence", () => {
  const plain = { ...HOUSE, bricked: { ...BRICKED, condition: null } }; // nothing else says how rough it is
  for (const theirs of [108000, 107500, 60000]) {
    const r = priceHouse({ ...plain, theirRepairs: theirs });
    assert.ok(r.misses.includes("rehab"), `their ${theirs} against the 108k floor`);
    assert.equal(r.rehab, 108000);
  }
  const over = priceHouse({ ...plain, theirRepairs: 115000 });
  assert.ok(!over.misses.includes("rehab"), "a figure above the floor is evidence");
  assert.equal(over.rehab, 115000);
});

test("a scope from under 8 photos that reads above the floor raises the rehab and holds the grade", () => {
  const plain = { ...HOUSE, bricked: { ...BRICKED, condition: null } };
  const r = priceHouse({ ...plain, scope: { total: 126000, photos: 5 } });
  assert.equal(r.rehab, 126000, "the higher read is kept");
  assert.ok(r.misses.includes("rehab"), "but 5 photos are not evidence");
  assert.notEqual(r.grade, "A");
  assert.match(r.rehabWhy, /5 photos/);
  const under = priceHouse({ ...plain, scope: { total: 50000, photos: 5 } });
  assert.equal(under.rehab, 108000, "a thin scope under the floor changes nothing");
  assert.ok(under.misses.includes("rehab"));
  // An earlier, heavier read of the same house (shadowPrice keeps 14 days of them) is kept too.
  const kept = priceHouse({ ...HOUSE, priorRehab: 118500 });
  assert.equal(kept.rehab, 118500);
  assert.equal(kept.rehabOwn, 108000, "what this read alone said");
});

// The engine hears the agent's earlier lines about the house (price-v2.js houseLines). Those lines
// may only add a hold or a cost: a heavy word two texts back prices the heavy tier, but it was never
// what made a house grade A before, so it doesn't now (only the text that started the run is
// `saidNow`).
test("the agent's earlier words about the house can raise the rehab but never make the engine surer of it", () => {
  const plain = { ...HOUSE, bricked: { ...BRICKED, condition: null } };
  const heard = priceHouse({ ...plain, said: "4417 Somerset Ln\nit needs everything, the last tenant wrecked it", saidNow: "4417 Somerset Ln" });
  assert.equal(heard.rehab, 150000, "the heavy tier at $100 a foot");
  assert.ok(heard.misses.includes("rehab"), heard.reasons.join(" | "));
  assert.notEqual(heard.grade, "A");
  const now = priceHouse({ ...plain, said: "it needs everything", saidNow: "it needs everything" });
  assert.equal(now.rehab, 150000);
  assert.ok(!now.misses.includes("rehab"), "said in the text that started the run: evidence, as before");
  const older = priceHouse({ ...plain, said: "it needs everything" });
  assert.ok(!older.misses.includes("rehab"), "a read with no saidNow is judged on said, as before");
});

test("four price-guessed comps from a widened ring are not a sure ARV", () => {
  const house = { sqft: 1500, yearBuilt: 1961, homeType: "SINGLE_FAMILY", list: 600000, scope: { total: 90000, photos: 20 } };
  const comps = (over) => ({ ...house, comps: { arv: 584000, n: 4, listing: 0, radius: 0.5, acrossInArv: 0, eraGivesWay: false, gutCheck: false, ...over } });
  for (const [why, over] of [["past the first ring", { radius: 1 }], ["an across-road comp", { acrossInArv: 1 }],
    ["the era band gave way", { eraGivesWay: true }], ["a gut check", { gutCheck: true }]]) {
    const r = priceHouse(comps(over));
    assert.ok(r.misses.includes("arv"), `${why}: ${r.reasons.join(" | ")}`);
  }
  assert.ok(!priceHouse(comps({ listing: 4, radius: 1 })).misses.includes("arv"), "four whose own listings say remodeled carry it");
  assert.ok(!priceHouse(comps({})).misses.includes("arv"), "price-guessed but close, same side, no give-way: as before");
  assert.ok(!priceHouse({ ...house, comps: { arv: 584000, n: 4 } }).misses.includes("arv"), "a read that never said how far it reached: as before");
});

// Matt, 2026-12-07: "we haven't been sending out offers really". A number under 70% of list was
// held, then passed with nothing said. The floor and the pass-note number ship at today's
// behaviour; he sets them.
test("the send floor ships at 70 and the pass note says no number until Matt turns them", () => {
  const d = normalizePricingV2(undefined);
  assert.equal(d.sendFloorPct, 70, "today's behaviour: nothing under 70% goes");
  assert.equal(d.passSaysNumber, false);
  assert.equal(normalizePricingV2({ sendFloorPct: 50 }).sendFloorPct, 50);
  assert.equal(normalizePricingV2({ sendFloorPct: 10 }).sendFloorPct, 70, "under 30 reads as the default");
  assert.equal(normalizePricingV2({ sendFloorPct: 90 }).sendFloorPct, 70, "over 70 means nothing: the triage already sends from 70");
  assert.equal(normalizePricingV2({ passSaysNumber: "yes" }).passSaysNumber, false, "only a real true turns it on");
  assert.equal(normalizePricingV2({ passSaysNumber: true }).passSaysNumber, true);
});
