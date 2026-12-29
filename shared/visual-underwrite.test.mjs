import test from "node:test";
import assert from "node:assert/strict";
import { checkVisualComp, goodReason, latestComps, normalizeSubject, normalizeVisualComp, visualVerdict , listingOf} from "./visual-underwrite.js";
import { bigBarrierLines } from "./same-side.js";

const NOW = Date.parse("2026-12-28T20:00:00Z");
const point = { lat: 47.86, lng: -121.7 };
const subject = normalizeSubject({ beds: 3, baths: 2, sqft: 1500, year_built: 1980, lot_sqft: 10000, material: "Wood siding" });
const raw = { address: "100 Main St, Sultan, WA 98294", url: "https://www.zillow.com/homedetails/x/123_zpid/", sold_price: "$450,000", sold_date: "2026-10-01",
  beds: 3, baths: 2, sqft: 1500, year_built: 1980, lot_sqft: 10000, material: "wood siding", decision: "keep", reason: "Same rambler style, 3 bed 2 bath" };
const check = (over = {}, more = {}) => checkVisualComp({ subject, comp: normalizeVisualComp({ ...raw, ...over }).comp, point, compPoint: { lat: 47.865, lng: -121.7 }, lines: [], now: NOW, ...more });
const failed = (r) => r.checks.filter((c) => c.ok === false).map((c) => c.key);

test("a comp that meets every rule passes", () => {
  assert.equal(check().decision, "passed");
  assert.equal(normalizeVisualComp(raw).comp.price, 450000);
  assert.equal(normalizeVisualComp(raw).comp.zpid, "123");
});

test("each rule holds at its edge and fails one past it", () => {
  for (const [ok, bad, key] of [
    [{ sqft: 1800 }, { sqft: 1801 }, "sqft"], [{ year_built: 1990 }, { year_built: 1991 }, "year"], [{ lot_sqft: 15000 }, { lot_sqft: 15001 }, "lot"],
    [{ sold_date: "2026-01-02" }, { sold_date: "2026-01-01" }, "sold"], [{ baths: 2 }, { baths: 2.5 }, "baths"], [{ beds: 3 }, { beds: 4 }, "beds"],
    [{}, { sold_date: "2027-03-01" }, "sold"],
  ]) {
    assert.equal(check(ok).decision, "passed", key);
    assert.deepEqual([check(bad).decision, failed(check(bad))], ["rejected", [key]]);
  }
  assert.deepEqual(failed(check({}, { compPoint: { lat: 47.875, lng: -121.7 } })), ["distance"]);
});

test("a missing fact never passes, and a missing lot or material is only noted", () => {
  for (const k of ["beds", "baths", "sqft", "year_built", "sold_price", "sold_date"]) assert.equal(check({ [k]: undefined }).decision, "review", k);
  assert.equal(check({ year_built: 1900 }).decision, "review", "Zillow's 1900 is a placeholder");
  assert.equal(check({ sold_date: "2026-02-31" }).decision, "review");
  assert.equal(check({}, { compPoint: null }).decision, "review");
  assert.equal(check({}, { lines: null }).decision, "review", "an unread map is not the same side");
  assert.equal(check({}, { subject: normalizeSubject(null) }).decision, "review");
  assert.equal(check({ lot_sqft: undefined, material: undefined }).decision, "passed");
});

test("good comps were thrown out for different siding; now it's only noted", () => {
  const r = check({ material: "Brick" });
  assert.equal(r.decision, "passed");
  const m = r.checks.find((c) => c.key === "material");
  assert.deepEqual([m.ok, m.note, m.detail], [false, true, "Brick vs Wood siding"]);
  assert.equal(check({ material: "Brick", beds: 4 }).decision, "rejected", "every other rule still holds");
});

test("good comps were thrown out for a street in between; a highway, a freeway, the railway or a river still counts", () => {
  const geometry = [{ lat: 47.8625, lon: -121.72 }, { lat: 47.8625, lon: -121.68 }];
  const across = (context) => failed(check({}, { lines: bigBarrierLines({ roads: [], rail: [], water: [], ...context }) }));
  const road = (cls, name, ...names) => ({ roads: [{ cls, name, names: [name, ...names], geometry }] });
  for (const ok of [road("tertiary", "NE Stephens St"), road("secondary", "Wright Rd East"), road("primary", "N 45th St")]) assert.deepEqual(across(ok), [], ok.roads[0].name);
  for (const big of [road("motorway", "", "I 5"), road("trunk", "Aurora Ave N", "WA 99"), road("primary", "Stevens Pass Hwy", "US 2"), road("secondary", "Main St", "WA 203"),
    { rail: [{ name: "", geometry }] }, { water: [{ name: "Skykomish River", geometry }] }]) assert.deepEqual(across(big), ["side"]);
  assert.equal(bigBarrierLines(null).length, 0);
});

test("the Bot can turn a comp down, but its keep is not enough", () => {
  assert.equal(check({ decision: "reject" }).decision, "rejected");
  assert.equal(check({ decision: "unsure" }).decision, "review");
  assert.equal(check({ decision: "reference_only" }).decision, "reference_only");
});

test("bad input is refused with a reason it can act on", () => {
  assert.match(normalizeVisualComp({ ...raw, address: "Sultan" }).error, /house number/);
  assert.match(normalizeVisualComp({ ...raw, decision: "great" }).error, /decision/);
  assert.match(normalizeVisualComp({ ...raw, reason: "Looks similar" }).error, /reason/);
  assert.equal(normalizeVisualComp({ ...raw, url: "https://zillow.com.evil.test/1_zpid/" }).comp.url, null);
  assert.equal(goodReason("looks similar to the subject."), false);
});

test("a house sent twice is one comp, and the verdict needs a pass, coverage and nothing waiting", () => {
  const two = latestComps([{ address: "100 Main Street, Sultan, WA 98294", n: 1 }, { address: "100 Main St, Sultan, WA 98294", n: 2 }]);
  assert.deepEqual(two.map((c) => c.n), [2]);
  assert.equal(visualVerdict({ comps: [{ verdict: "passed" }, { verdict: "rejected" }], mapViews: 6 }).status, "done");
  assert.equal(visualVerdict({ comps: [{ verdict: "passed" }], mapViews: 1 }).status, "review");
  assert.equal(visualVerdict({ comps: [{ verdict: "passed" }, { verdict: "review" }], mapViews: 6 }).status, "review");
  assert.equal(visualVerdict({ comps: [], mapViews: 6 }).status, "review");
});

test("the list price is read out of Grok's notes when it wasn't given by itself", () => {
  const price = (notes) => listingOf({ notes }).price ?? null;
  for (const [notes, want] of [
    ["Listed for sale at $475K (listed 2026-10-14) as a fixer.", 475000],
    ["Rough/dated 1918 home (listed $220K, 14 photos).", 220000],
    ["Listed active at $375K as-is 'Fixer' (cut from $389,990 on 12/22).", 375000],
    ["Subject is actively listed at $469,999 and mostly updated", 469999],
    ["Listing (pending at $459K since 2026-12-07; 37 photos)", 459000],
    ["Listed at $1.25M.", 1250000],
    ["Dated kitchen (new kitchen ~$20K)", null],
    ["Listed as Fixer (29 photos). New kitchen $45K", null],
    ["Listed for rent at $2,400 a month", null],
    ["Listed, Zestimate $500K", null],
  ]) assert.equal(price(notes), want, notes);
  for (const notes of ["Off market. Kitchen dated.", "Nobody has seen the condition. Off market with one exterior photo only", "Not for sale. Old kitchen", "Off market; last listed at $300K in 2017"])
    assert.deepEqual(listingOf({ notes }), { offMarket: true }, notes);
  assert.deepEqual(listingOf({ notes: "Matched to two off market comps" }), {});
  assert.deepEqual(listingOf({ listPrice: 0, notes: "listed $220K" }), { offMarket: true });
  assert.deepEqual(listingOf({ listPrice: 300000 }), { price: 300000 });
  assert.deepEqual(listingOf(null), {});
});
