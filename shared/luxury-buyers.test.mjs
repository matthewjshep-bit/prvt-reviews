// luxury-buyers.test.mjs — who a teardown lot goes to, and what the Luxury
// page's Buyers tab says about each of them (2026-12-01). Names are made up.

import test from "node:test";
import assert from "node:assert/strict";
import { luxuryBuyerFit, luxuryBuyBox, builderExits, builtLine, buildersNotInBook, pocketsOf, agentNotBuyer, LUXURY_WHY, AGENT_NOT_BUYER } from "./luxury-buyers.js";

const builderFromExits = {
  contactId: "b1", name: "Cedar Homes", tags: ["investor", "builder", "dispo-type-new-construction", "dispo-source-builder-exits", "lot-pocket-medina", "dispo-city-medina"],
  markets: { cities: ["medina"], regions: ["eastside"], types: ["new-construction"] }, buybox: {},
};
const flipper = { contactId: "f1", name: "Pat Flip", tags: ["investor", "dispo-type-flip", "dispo-city-kent"], markets: { cities: ["kent"], regions: ["south-king"], types: ["flip"] }, buybox: { areasRaw: "Kent", priceMax: 500000 } };

test("a builder the lot finder found is a luxury buyer, with why", () => {
  const fit = luxuryBuyerFit(builderFromExits);
  assert.equal(fit.fits, true);
  assert.deepEqual(fit.why, ["sold_build", "builds"]);
  assert.equal(LUXURY_WHY.sold_build, "sold a new build in a pocket");
  assert.deepEqual(pocketsOf(builderFromExits), ["medina"]);
});

test("a flipper with no word about land is not, and a buy box that says land is", () => {
  assert.equal(luxuryBuyerFit(flipper).fits, false);
  assert.deepEqual(luxuryBuyerFit(flipper).why, []);
  const landBox = { ...flipper, buybox: { propertyTypes: ["sfr", "land"], lotMin: 8000 } };
  assert.deepEqual(luxuryBuyerFit(landBox), { fits: true, why: ["land_box"], refuses: false, agent: "" });
});

test("their own words count: new construction, land, or being a builder", () => {
  const said = { ...flipper, read: { fields: { strategies: ["flip", "new_construction"], role: "builder" } } };
  assert.deepEqual(luxuryBuyerFit(said).why, ["said_builds", "said_builder"]);
  const land = { ...flipper, read: { fields: { strategies: ["land_development"] } } };
  assert.deepEqual(luxuryBuyerFit(land).why, ["said_land"]);
  assert.equal(luxuryBuyerFit({ ...flipper, read: { fields: { property_types: ["land"] } } }).why[0], "land_box");
});

test("someone who buys mobile homes only never sees a lot, builder tag or not", () => {
  const mobile = { ...builderFromExits, buybox: { exclusions: "manufactured homes only" } };
  const fit = luxuryBuyerFit(mobile);
  assert.equal(fit.fits, false);
  assert.equal(fit.refuses, true);
  assert.ok(fit.why.length > 0, "the evidence is still listed, so Matt can see what the tag says");
});

test("the buy box reads as a lot buyer: the record first, their words where the record is silent", () => {
  assert.deepEqual(luxuryBuyBox({ buybox: { lotMin: 9000, priceMin: 1500000, priceMax: 2500000, propertyTypes: ["land", "sfr"], exclusions: "no busy roads" } }),
    ["lots 9,000+ sqft", "$1.5M–$2.5M", "Land, Single family", "no busy roads"]);
  assert.deepEqual(luxuryBuyBox({ buybox: {}, read: { fields: { lot_min: 10000, price_max: 2000000, property_types: ["land"], dealbreakers: ["slopes", "no view"] } } }),
    ["lots 10,000+ sqft", "up to 2M", "Land", "slopes, no view"]);
  assert.deepEqual(luxuryBuyBox({ buybox: { priceMin: 1000000 } }), ["$1M+"]);
  assert.deepEqual(luxuryBuyBox({}), []);
});

const builders = [
  { builderKey: "1 elm st", status: "imported", contactId: "b1", doc: { address: "1 Elm St, Medina, WA", exitPrice: 3400000, exitDate: "2026-05-02", lotSqft: 12000, priorLotPrice: 1500000 } },
  { builderKey: "2 oak st", status: "imported", contactId: "b1", doc: { address: "2 Oak St, Medina, WA", exitPrice: 2900000, exitDate: "2025-09-10", lotSqft: 9000, priorLotPrice: 1200000, builderExit: { price: 3000000, date: "2025-10-01" } } },
  { builderKey: "3 fir st", status: "no_phone", contactId: null, doc: { address: "3 Fir St, Medina, WA", exitPrice: 4100000, exitDate: "2026-07-01", builder: "Fir Homes LLC" } },
  { builderKey: "4 ash st", status: "new", doc: { address: "4 Ash St, Clyde Hill, WA", exitPrice: 3800000, exitDate: "2026-03-01" } },
];

test("what a builder in the book has built and sold, off the finder's rows", () => {
  const x = builderExits(builders).get("b1");
  assert.equal(x.sold, 2);
  assert.deepEqual(x.lastExit, { price: 3400000, date: "2026-05-02", address: "1 Elm St" });
  assert.deepEqual(x.lots, [9000, 12000]);
  assert.deepEqual(x.lotBuys, [1200000, 1500000]);
  assert.equal(builtLine(x), "2 sold · last $3.4M (2026-05) · lots 9k–12k sqft · paid $1.2M–$1.5M for the lot");
  assert.equal(builtLine(null), "");
  assert.equal(builderExits(builders).has("3 fir st"), false, "a build with no contact belongs to nobody in the book");
});

test("the builders not in the book yet, newest sale first", () => {
  assert.deepEqual(buildersNotInBook(builders).map((r) => r.builderKey), ["3 fir st", "4 ash st"]);
});

test("an agent is never a luxury buyer, whatever the evidence: developers and builders only (Matt, 2026-12-01)", () => {
  const land = { buybox: { propertyTypes: ["land"] } };
  const listingAgent = { contactId: "a1", tags: ["lot-listing-agent", "dispo-city-medina", "investor-active"], ...land };
  assert.equal(agentNotBuyer(listingAgent), "the listing agent on a new build");
  assert.equal(luxuryBuyerFit(listingAgent).fits, false);
  assert.deepEqual(luxuryBuyerFit(listingAgent).why, ["land_box"], "the evidence still reads; the agent mark overrides it");
  assert.equal(luxuryBuyerFit({ tags: ["investor", "dispo-role-realtor", "builder"] }).fits, false);
  assert.equal(agentNotBuyer({ tags: ["agent-outreach-king-county-wa-aug-6"] }), 'tagged "agent-outreach-king-county-wa-aug-6"');
  assert.equal(agentNotBuyer({ tags: ["investor", "builder"], read: { fields: { role: "agent_investor" } } }), "told us they're an agent");
  assert.equal(agentNotBuyer({ tags: ["investor"], email: "pat@windermere.com" }), "a brokerage email");
  assert.equal(agentNotBuyer({ tags: ["investor"], email: "pat@jh1realty.com" }), "a brokerage email");
  assert.equal(agentNotBuyer({ tags: ["investor"], read: { fields: { company: "Coldwell Banker Bain" } } }), "a brokerage");
  assert.equal(AGENT_NOT_BUYER, "an agent, not a buyer");
});

test("a builder is not mistaken for an agent by their own company's email or name", () => {
  for (const i of [
    { tags: ["investor", "builder"], email: "sam@andersonfamilyconstruction.com", read: { fields: { role: "builder", company: "Anderson Family Construction" } } },
    { tags: ["investor", "builder"], email: "sam@lombarddevelopers.com" },
    { tags: ["investor", "builder"], email: "sam@gmail.com", read: { fields: { company: "Sage Homes NW" } } },
    { tags: ["investor", "dispo-type-new-construction"], markets: { types: ["new-construction"] }, email: "sam@cbre.com" },
  ]) {
    assert.equal(agentNotBuyer(i), "", JSON.stringify(i.email || i.read));
    assert.equal(luxuryBuyerFit(i).fits, true);
  }
});

test("a lot a builder bought off the county's deeds counts as a lot they hold, not a house they sold", () => {
  const rows = [
    ...builders,
    { builderKey: "kc:1", status: "imported", contactId: "b1", doc: { address: "5 Elm St, Medina, WA", kind: "lot_buy", priorLotPrice: 2500000, priorLotDate: "2026-09-01", lotSqft: 18000 } },
  ];
  const x = builderExits(rows).get("b1");
  assert.equal(x.sold, 2);
  assert.equal(x.bought, 1);
  assert.deepEqual(x.lastExit, { price: 3400000, date: "2026-05-02", address: "1 Elm St" }, "the lot buy isn't an exit");
  assert.deepEqual(x.lotBuys, [1200000, 2500000]);
  assert.equal(builtLine(x), "2 sold · 1 lot bought, not sold yet · last $3.4M (2026-05) · lots 9k–18k sqft · paid $1.2M–$2.5M for the lot");
  assert.equal(builtLine({ sold: 0, bought: 2 }), "2 lots bought, not sold yet");
});

test("each buyer shows on the map at the pockets they're tagged for and the cities they buy in, most buyers first", async () => {
  const { buyerPlaces } = await import("./luxury-buyers.js");
  const pockets = [{ id: "clyde-hill", name: "Clyde Hill", lat: 47.63, lng: -122.21 }, { id: "medina", name: "Medina", lat: 47.62, lng: -122.23 }, { id: "nowhere", name: "No center" }];
  const inv = [
    { contactId: "a", tags: ["lot-pocket-clyde-hill"], markets: { cities: ["bellevue", "kirkland"] } },
    { contactId: "b", tags: ["lot-pocket-clyde-hill", "lot-pocket-nowhere"], markets: { cities: ["bellevue", "atlantis"] } },
    { contactId: "c", tags: [], markets: { cities: [] } },
  ];
  const places = buyerPlaces(inv, pockets);
  assert.deepEqual(places.map((p) => [p.key, p.buyers]), [["city:bellevue", ["a", "b"]], ["pocket:clyde-hill", ["a", "b"]], ["city:kirkland", ["a"]]]);
  const ch = places.find((p) => p.key === "pocket:clyde-hill");
  assert.deepEqual([ch.kind, ch.label, ch.lat, ch.lng], ["pocket", "Clyde Hill", 47.63, -122.21]);
  assert.equal(places.find((p) => p.key === "city:kirkland").label, "Kirkland");
});
