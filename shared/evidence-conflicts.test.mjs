// Two things we were told about a house that can't both be true (the
// 2026-12-12 audit). Made-up streets and words.
import { test } from "node:test";
import assert from "node:assert/strict";
import { addressConflicts, correctedNumber, zillowPlaces, rehabConflicts, saysDone, photosLookDone, askConflict } from "./evidence-conflicts.js";
import { needsMattByContact } from "./needs-matt.js";

const areas = (...g) => g.map((grade, i) => ({ area: `a${i}`, grade }));
const GOOD = areas("good", "good", "good", "good", "good", "good", "good", "good", "good", "fair", "not_visible", "not_visible");

test("an agent who corrects the house number isn't priced on the old one", () => {
  assert.deepEqual(correctedNumber("Sorry, it's 2217 not 2210"), { right: "2217", wrong: "2210" });
  assert.deepEqual(correctedNumber("not 2210, it's 2217"), { right: "2217", wrong: "2210" });
  assert.equal(correctedNumber("I'm not sure, 3 beds"), null);
  const at = (address, said) => addressConflicts({ address, said });
  assert.match(at("2210 Walnut Ave SW, Seattle, WA", "Sorry, it's 2217 not 2210")[0], /corrected the number to 2217/);
  assert.deepEqual(at("2217 Walnut Ave SW, Seattle, WA", "Sorry, it's 2217 not 2210"), []);
  assert.match(at("2210 Walnut Ave SW, Seattle, WA", "what about 2217 Walnut Ave SW?")[0], /their text says 2217 Walnut Ave, and this is 2210/);
  assert.deepEqual(at("2210 Walnut Ave SW, Seattle, WA", "2210 Walnut Ave SW and 2217 Walnut Ave SW are both mine"), [], "they named both");
  assert.deepEqual(at("2210 Walnut Ave SW, Seattle, WA", "it needs a roof, 1950 build"), []);
  assert.deepEqual(at("Walnut Ave SW, Seattle", "2217 Walnut Ave SW"), [], "no number of ours to disagree with");
});

test("a listing for the house next door, or another state, is a conflict", () => {
  const z = (street, state = "WA") => addressConflicts({ address: "18 Larch Ln, Kent, WA 98031", zillow: { street, state } });
  assert.deepEqual(z("18 Larch Ln"), []);
  assert.match(z("20 Larch Ln")[0], /facts and photos are for 20 Larch Ln/);
  assert.match(z("18 Larch Ln", "OH")[0], /in OH, not WA/);
  assert.deepEqual(addressConflicts({ address: "18 Larch Ln, Kent, WA", zillow: null }), []);
});

test("Zillow only stands in for the map on the same number, street, direction and a state we work", () => {
  const point = { lat: 47.4, lng: -122.2 };
  const ok = (address, street, state = "WA", p = point) => zillowPlaces({ address, zillow: { street, city: "Kent", state, zip: "98031" }, point: p });
  assert.equal(ok("3021 Alder Street", "3021 Alder St"), true);
  assert.equal(ok("3021 Alder Street", "3023 Alder St"), false);
  assert.equal(ok("3021 Alder Street", "3021 Cedar St"), false);
  assert.equal(ok("3021 Alder Street", "3021 Alder St", "OH"), false);
  assert.equal(ok("3021 Alder Street, Bend, OR", "3021 Alder St", "WA"), false);
  assert.equal(ok("5627 213th St SE", "5627 213th St SW"), false);
  assert.equal(ok("Alder Street", "3021 Alder St"), false, "no number typed");
  assert.equal(ok("3021 Alder Street", "3021 Alder St", "WA", null), false);
});

test("a gut priced on one word, on a house the photos show finished, is a conflict", () => {
  const base = { rehab: 390000, sqft: 2600, why: 'a gut at $150/sqft: the agent said "teardown"', areas: GOOD, photos: 39 };
  assert.match(rehabConflicts(base)[0], /\$390k of work .* photos grade 9 of 10 areas good and none poor/);
  assert.deepEqual(rehabConflicts({ ...base, photos: 5 }), [], "five photos can't see a house");
  assert.deepEqual(rehabConflicts({ ...base, areas: areas("good", "good", "good", "good", "good", "good", "good", "good", "good", "poor") }), [], "one poor area is a reason for the work");
  assert.deepEqual(rehabConflicts({ ...base, areas: areas("dated", "dated", "dated", "fair", "fair", "good", "good", "good") }), []);
  assert.deepEqual(rehabConflicts({ ...base, rehab: 60000 }), [], "$23/sqft is paint and floors");
  assert.deepEqual(rehabConflicts({ ...base, sqft: 0 }), []);
  assert.equal(photosLookDone([], 40), null);
});

test("a listing that says it was rebuilt disagrees with a heavy rehab, and one waiting to be remodeled doesn't", () => {
  const r = (remarks) => rehabConflicts({ rehab: 200000, sqft: 2000, why: "", remarks });
  assert.match(r("Rebuilt in 2019 from the foundation up.")[0], /the listing says "rebuilt in 2019"/);
  assert.equal(saysDone("Fully remodeled kitchen and baths"), "Fully remodeled");
  assert.equal(saysDone("Great bones, needs to be fully renovated"), "");
  assert.deepEqual(r("Original condition, bring your contractor"), []);
});

test("a yes far under the list price tells Matt to check it's the same house before he approves it", () => {
  assert.match(askConflict({ theirs: 435000, list: 700000 }), /62% of the \$700k list price/);
  assert.equal(askConflict({ theirs: 600000, list: 700000 }), "");
  assert.equal(askConflict({ theirs: 435000, list: 0 }), "");
  assert.equal(askConflict({ theirs: 1500, list: 2900 }), "", "a rent isn't a list price");
  const offer = (askingPrice) => ({ id: "o1", contactId: "c1", address: "9 Elm St, Kent, WA", status: "countered", calc: { inputs: { askingPrice } } });
  const why = (list) => needsMattByContact([{ id: "approve_number:o1", kind: "approve_number", contactId: "c1", offerId: "o1", address: "9 Elm St, Kent, WA", amount: 435000 }], { offers: [offer(list)] }).get("c1").why;
  assert.match(why(700000), /check it's about this house, then approve the number/);
  assert.equal(why(500000), "They agreed on 9 Elm St at 435K: approve the number in Offers → Needs you, then the machine asks for the write-up");
});
