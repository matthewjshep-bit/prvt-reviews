// lot-finder.test.mjs — the teardown lane's front end, the pure parts. Names
// and addresses are made up.

import test from "node:test";
import assert from "node:assert/strict";
import {
  placeName,
  normalizeLotFinder, pocketReady, propertySearchBody, ownerFromProperty, pickToTrace, traceLookupBody,
  phonesFromTrace, reachable, lotOwnerText, nextOwnerStep, lotOwnerTags, suggestPocket, OPEN_TEXTS, FOLLOW_TEXTS,
} from "./lot-finder.js";

const pocket = { id: "clyde-hill", name: "Clyde Hill", lat: 47.63, lng: -122.21, radiusMiles: 1, lotSqftMin: 30000, yearBuiltMax: 1980, yearsOwnedMin: 5, bandLo: 1900000, bandHi: 2300000 };

test("the finder ships off, dry, with texts waiting for Matt, and the settings come back the same twice", () => {
  const d = normalizeLotFinder(undefined);
  assert.equal(d.enabled, false);
  assert.equal(d.traceDailyCap, 0, "0 = no cap");
  assert.equal(d.dailyNew, 0);
  assert.equal(d.dryRun, true);
  assert.equal(d.autoSend, false);
  assert.equal(d.focus, "builders", "builders first (Matt, 2026-12-01): nothing to an owner until he says so");
  assert.equal(normalizeLotFinder({ focus: "both" }).focus, "both");
  assert.equal(normalizeLotFinder({ focus: "owners" }).focus, "builders");
  assert.deepEqual(d.pockets, []);
  const once = normalizeLotFinder({ enabled: true, dryRun: false, pockets: [{ name: "Clyde Hill", address: "1 Main St, Clyde Hill, WA", lat: "47.63", lng: "-122.21", lotSqftMin: "30000", bandLo: "1.9e6", bandHi: 2300000 }, { name: "Clyde Hill" }] });
  assert.equal(once.pockets.length, 1, "two pockets with the same name are one");
  assert.equal(once.pockets[0].id, "clyde-hill");
  assert.equal(once.pockets[0].bandLo, 1900000);
  assert.deepEqual(normalizeLotFinder(once), once);
});

test("a pocket is ready with a center and a name; the price band is for the reply", () => {
  assert.equal(pocketReady(pocket), true);
  assert.equal(pocketReady({ ...pocket, bandLo: 0 }), true, "the band is for the reply, not the first text");
  assert.equal(pocketReady({ ...pocket, name: "", address: "" }), false, "the text names the neighborhood");
  assert.equal(pocketReady({ ...pocket, lat: 0 }), false);
  assert.equal(pocketReady({ ...pocket, enabled: false }), false);
});

test("the parcel search asks for old single-family houses on big lots, owned a while, inside the circle", () => {
  const b = propertySearchBody(pocket, { size: 100, resultIndex: 200 });
  assert.equal(b.property_type, "SFR");
  assert.equal(b.year_built_max, 1980);
  assert.equal(b.lot_size_min, 30000);
  assert.equal(b.years_owned_min, 5);
  assert.equal(b.radius, 1);
  assert.equal(b.size, 100);
  assert.equal(b.resultIndex, 200);
});

const record = { id: 123456, address: { street: "9 Lakeview Ln", city: "Clyde Hill", state: "WA", zip: "98004" }, mailAddress: { street: "PO Box 9", city: "Bellevue", state: "WA", zip: "98009" },
  owner1FirstName: "Pat", owner1LastName: "Example", yearBuilt: 1962, lotSquareFeet: 34000, squareFeet: 2300, lastSaleDate: "2009-05-01", lastSaleAmount: "900000", estimatedValue: 1800000, ownerOccupied: true, latitude: 47.63, longitude: -122.21 };

test("an owner row keeps the house, the owner of record and the teardown facts, and knows whether there's a person to look up", () => {
  const o = ownerFromProperty(record, pocket);
  assert.equal(o.ownerKey, "rapi:123456");
  assert.equal(o.pocketId, "clyde-hill");
  assert.equal(o.doc.house.street, "9 Lakeview Ln");
  assert.equal(o.doc.mail.city, "Bellevue");
  assert.equal(o.doc.person, true);
  assert.equal(o.doc.lotSqft, 34000);
  assert.equal(o.doc.lastSaleAmount, 900000);
  const llc = ownerFromProperty({ ...record, owner1FirstName: "", owner1LastName: "", companyName: "Lakeview Holdings LLC" }, pocket);
  assert.equal(llc.doc.person, false);
  assert.equal(ownerFromProperty({ address: {} }, pocket), null);
});

test("the trace picks new rows, people first, up to the day's cap, and looks a person up by name", () => {
  const rows = [
    { ownerKey: "a", status: "new", firstSeen: "2026-11-20", doc: { person: false, house: { street: "1 A St", city: "X", state: "WA" } } },
    { ownerKey: "b", status: "new", firstSeen: "2026-11-21", doc: { person: true, first: "Pat", last: "Example", house: { street: "2 B St", city: "X", state: "WA", zip: "98004" } } },
    { ownerKey: "c", status: "traced", firstSeen: "2026-11-19", doc: { person: true, house: { street: "3 C St" } } },
    { ownerKey: "d", status: "new", firstSeen: "2026-11-22", doc: { person: true, first: "Sam", last: "Sample", house: { street: "4 D St", city: "X", state: "WA" } } },
  ];
  const picked = pickToTrace(rows, { cap: 2 });
  assert.deepEqual(picked.map((r) => r.ownerKey), ["b", "d"]);
  assert.deepEqual(traceLookupBody(rows[1]), { address: "2 B St", city: "X", state: "WA", zip: "98004", find_owner: false, first_name: "Pat", last_name: "Example" });
  assert.deepEqual(traceLookupBody(rows[0]), { address: "1 A St", city: "X", state: "WA", find_owner: true });
});

test("only a cell that isn't on a do-not-call list, from someone who isn't a litigator, is reachable", () => {
  const result = { hit: true, persons: [
    { first_name: "Pat", litigator: false, phones: [{ number: "(206) 555-0142", type: "Mobile", dnc: false, rank: 2 }, { number: "2065550100", type: "Landline", dnc: false, rank: 1 }, { number: "2065550199", type: "Mobile", dnc: true, rank: 3 }] },
    { first_name: "Lee", litigator: true, phones: [{ number: "4255550101", type: "Mobile", dnc: false, rank: 1 }] },
    { first_name: "Gone", deceased: true, phones: [{ number: "4255550102", type: "Mobile", dnc: false, rank: 1 }] },
  ] };
  const phones = phonesFromTrace(result);
  assert.equal(phones.length, 4);
  assert.equal(phones[0].number, "+12065550142", "cells first, by rank");
  assert.deepEqual(reachable(phones).map((p) => p.number), ["+12065550142"]);
  assert.deepEqual(phonesFromTrace({ hit: false }), []);
});

test("every first text names the neighborhood and the street with no number and no blank left over, and drops the greeting when there's no first name", () => {
  for (let i = 0; i < OPEN_TEXTS.length; i++) {
    const t = lotOwnerText({ step: "open", variant: i, first: "Pat", street: "9 Lakeview Ln, Clyde Hill, WA 98004", pocket: "Clyde Hill" });
    assert.ok(t.includes("9 Lakeview Ln"), t);
    assert.ok(t.includes("Clyde Hill"), t);
    assert.ok(t.includes("Pat"), t);
    assert.doesNotMatch(t, /[{}$]/);
    assert.doesNotMatch(t, /\d\.\d+M|\d+k\b/, "no number in the first text (Matt, 2026-11-23)");
    assert.ok(t.length <= 300, `${t.length} chars`);
    assert.equal((t.match(/\?/g) || []).length, 1, "one question");
  }
  const noName = lotOwnerText({ step: "open", variant: 1, first: "", street: "9 Lakeview Ln", pocket: "Clyde Hill" });
  assert.doesNotMatch(noName, /[{}]/);
  assert.match(noName, /^This is Matt/);
  assert.equal(lotOwnerText({ step: "open", first: "Pat", street: "9 Lakeview Ln", pocket: "" }), "", "no neighborhood, no text");
  for (let i = 0; i < FOLLOW_TEXTS.length; i++) {
    const f = lotOwnerText({ step: "follow", variant: i, first: "Pat", street: "9 Lakeview Ln" });
    assert.doesNotMatch(f, /[{}]/);
    assert.ok(f.includes("9 Lakeview Ln"));
  }
});

test("the first text once imported, one follow-up a day after it went, then nothing; any answer stops it", () => {
  const T0 = Date.parse("2026-11-24T18:00:00Z");
  const imported = { type: "import", at: new Date(T0).toISOString() };
  assert.equal(nextOwnerStep({ events: [], now: T0 }).step, null);
  assert.equal(nextOwnerStep({ events: [imported], now: T0 }).step, "open");
  const queued = { type: "lot_owner_queued", at: new Date(T0 + 1000).toISOString(), data: { step: "open" } };
  assert.equal(nextOwnerStep({ events: [imported, queued], now: T0 + 3600000 }).step, null, "the draft hasn't gone yet");
  const sent = { type: "lot_owner_sent", at: new Date(T0 + 7200000).toISOString(), data: { step: "open" } };
  assert.equal(nextOwnerStep({ events: [imported, queued, sent], now: T0 + 7200000 + 3600000 }).step, null, "too soon for the follow-up");
  assert.equal(nextOwnerStep({ events: [imported, queued, sent], now: T0 + 7200000 + 90000000 }).step, "follow");
  const fq = { type: "lot_owner_queued", at: new Date(T0 + 90000000).toISOString(), data: { step: "follow" } };
  assert.match(nextOwnerStep({ events: [imported, queued, sent, fq], now: T0 + 200000000 }).why, /done/);
  const replied = { type: "lot_owner_replied", at: new Date(T0 + 8000000).toISOString() };
  assert.match(nextOwnerStep({ events: [imported, queued, sent, replied], now: T0 + 90000000 }).stop, /yours to call/);
  const opted = { type: "unsubscribed", at: new Date(T0 + 8000000).toISOString() };
  assert.match(nextOwnerStep({ events: [imported, queued, sent, opted], now: T0 + 90000000 }).stop, /opted out/);
});

// 2026-12-15: Matt can add a seller by hand. The finder may reach that house weeks later.
test("a seller Matt is already tracking never gets a cold first text, even when the finder imports them later", () => {
  const T0 = Date.parse("2026-12-15T18:00:00Z");
  const tracked = { type: "lot_owner_stage", at: new Date(T0).toISOString(), data: { stage: "talk" } };
  const imported = { type: "import", at: new Date(T0 + 9 * 86400000).toISOString() };
  assert.match(nextOwnerStep({ events: [tracked, imported], now: T0 + 10 * 86400000 }).stop, /Sellers list/);
});

test("an owner contact is tagged apart from agents and buyers, by pocket", () => {
  assert.deepEqual(lotOwnerTags(pocket), ["lot-owner", "lot-pocket-clyde-hill"]);
});

test("the pocket's numbers come off the new builds' lots and the teardowns that sold inside that band", () => {
  const s = suggestPocket({
    newBuilds: [{ price: 4100000, lotSqft: 43560, sqft: 6000 }, { price: 5250000, lotSqft: 32670, sqft: 7200 }, { price: 4600000, lotSqft: 32670, sqft: 6500 }],
    teardowns: [
      { price: 1050000, lotSqft: 34848, yearBuilt: 1971 }, { price: 1300000, lotSqft: 32670, yearBuilt: 1968 }, { price: 1300000, lotSqft: 42000, yearBuilt: 1963 },
      { price: 1350000, lotSqft: 34848, yearBuilt: 1974 }, { price: 1560000, lotSqft: 43560, yearBuilt: 1966 },
      { price: 700000, lotSqft: 9000, yearBuilt: 1990 },   // a small lot: out of the band
    ],
  });
  assert.equal(s.lotSqftMin, 29403);
  assert.equal(s.lotSqftMax, 47916);
  assert.equal(s.teardowns, 5);
  assert.equal(s.yearBuiltMax, 1980, "the newest teardown, 1974, rounded up to the decade");
  assert.equal(s.lotValue, 1300000);
  assert.equal(s.bandLo, 1300000);
  assert.equal(s.bandHi, 1350000);
  assert.equal(s.exitLo, 4100000);
  assert.equal(s.exitHi, 5250000);
});

test("a new build that sold reads as a builder lead: the exit, the lot buy before it, the builder the listing names or its agent", async () => {
  const { builderFromNewBuild, builderName, builderTags, builderOpener } = await import("./lot-finder.js");
  assert.equal(builderName("Another stunning home built by Mystery Homes LLC on a private acre"), "Mystery Homes LLC");
  assert.equal(builderName("Welcome to this Pacific Crest Homes masterpiece"), "Pacific Crest Homes");
  assert.equal(builderName("Beautiful remodel with a view"), "");
  const row = { address: "12 Summit Dr, Clyde Hill, WA 98004", price: 4600000, saleDate: "2026-06-10", lotSqft: 32670, sqft: 6500, yearBuilt: 2026 };
  const facts = { description: "Built by Mystery Homes, this 6,500 sqft estate…", sales: [{ date: "2026-06-10", price: 4600000 }, { date: "2023-09-01", price: 1100000 }, { date: "2001-03-01", price: 400000 }],
    agent: { name: "Ann Agent", phone: "(425) 555-0177", email: "" }, brokerage: "Example Realty" };
  const b = builderFromNewBuild({ row, facts, pocket: { id: "clyde-hill" }, now: Date.parse("2026-11-24T18:00:00Z") });
  assert.equal(b.builderKey, "nb:12-summit-dr-clyde-hill-wa-98004");
  assert.equal(b.doc.exitPrice, 4600000);
  assert.equal(b.doc.priorLotPrice, 1100000, "the sale before the exit, a year or more earlier and well under it");
  assert.equal(b.doc.priorLotDate, "2023-09-01");
  assert.equal(b.doc.builder, "Mystery Homes");
  assert.equal(b.doc.agent.phone, "+14255550177");
  assert.equal(b.doc.reach, "none", "the agent is a reference, never who we reach");
  const noBuilder = builderFromNewBuild({ row, facts: { ...facts, description: "Stunning new estate" }, pocket: { id: "x" } });
  assert.equal(noBuilder.doc.name, "Ann Agent (listing agent)");
  assert.equal(builderFromNewBuild({ row: { address: "", price: 0 } }), null);
  assert.deepEqual(builderTags({ id: "clyde-hill" }), ["investor", "builder", "dispo-type-new-construction", "dispo-source-builder-exits", "lot-pocket-clyde-hill"]);
  const t = builderOpener({ first: "Ann", exit: b.doc, lotStreet: "9 Lakeview Ln, Clyde Hill", assignAt: 1300000 });
  assert.equal(t, "Ann, Matt Shepherd here. Saw you sold 12 Summit Dr for 4.6M, looks like the lot ran 1.1M, congrats. I've got an off-market lot of similar size a few blocks away at 9 Lakeview Ln at 1.3M, fits the building envelope of the one you just did. Any interest?");
  assert.doesNotMatch(t, /\$/);
});

test("a house inside an enabled pocket, big and old enough, belongs to the lane; one outside, too small, too new or unknown doesn't", async () => {
  const { pocketFor, lotHold, milesApart, LOT_HOLD } = await import("./lot-finder.js");
  const p = { ...pocket, enabled: true };
  assert.ok(Math.abs(milesApart({ lat: 47.63, lng: -122.21 }, { lat: 47.63, lng: -122.19 }) - 0.93) < 0.05);
  assert.equal(pocketFor({ lat: 47.635, lng: -122.212, lotSqft: 34000, yearBuilt: 1962 }, [p])?.id, "clyde-hill");
  assert.equal(pocketFor({ lat: 47.70, lng: -122.21, lotSqft: 34000, yearBuilt: 1962 }, [p]), null, "outside the circle");
  assert.equal(pocketFor({ lat: 47.635, lng: -122.212, lotSqft: 9000, yearBuilt: 1962 }, [p]), null, "too small");
  assert.equal(pocketFor({ lat: 47.635, lng: -122.212, lotSqft: 34000, yearBuilt: 1995 }, [p]), null, "too new");
  assert.equal(pocketFor({ lat: 47.635, lng: -122.212, lotSqft: 0, yearBuilt: 1962 }, [p]), null, "no lot on record");
  assert.equal(pocketFor({ lat: 47.635, lng: -122.212, lotSqft: 34000, yearBuilt: 1962 }, [{ ...p, enabled: false }]), null, "pocket off");
  const h = lotHold(p, { lotSqft: 34000, yearBuilt: 1962 });
  assert.ok(LOT_HOLD.test(h));
  assert.match(h, /inside the Clyde Hill pocket \(34,000 sqft lot, built 1962\)/);
  assert.match(lotHold(null), /a homeowner the lot finder texted/);
});

test("no owner text says cash: we fund with hard money (Matt, 2026-09-28)", () => {
  for (const t of [...OPEN_TEXTS, ...FOLLOW_TEXTS]) assert.doesNotMatch(t, /\bcash\b/i, t);
});

test("a 1990s house, a condo with a unit number, or a house as big as the new builds is not a teardown for the band", () => {
  const s = suggestPocket({
    newBuilds: [{ price: 5000000, lotSqft: 12000, sqft: 5000 }, { price: 6000000, lotSqft: 17000, sqft: 6500 }, { price: 2800000, lotSqft: 1100, sqft: 650 }],
    teardowns: [
      { address: "1 Old Ln", price: 2040000, lotSqft: 8712, sqft: 1564, yearBuilt: 1967 },
      { address: "2 Old Ln", price: 2690000, lotSqft: 7222, sqft: 2053, yearBuilt: 1951 },
      { address: "3 Newer Ln", price: 4690000, lotSqft: 23522, sqft: 3842, yearBuilt: 1997 },
      { address: "4 Big Old Ln", price: 6800000, lotSqft: 18731, sqft: 6283, yearBuilt: 1985 },
      { address: "706 99th Ave NE #716", price: 2150000, lotSqft: 35284, sqft: 2250, yearBuilt: 1980 },
    ],
  });
  assert.equal(s.exits, 2, "the condo isn't an exit");
  assert.equal(s.lotSqftMin, 10800, "10% of the houses' lots, less a tenth");
  assert.equal(s.teardowns, 0, "the two real teardowns sit on lots under the band; the rest aren't teardowns");
  const wide = suggestPocket({ newBuilds: [{ price: 5000000, lotSqft: 7000, sqft: 5000 }, { price: 6000000, lotSqft: 17000, sqft: 6500 }],
    teardowns: [{ address: "1 Old Ln", price: 2040000, lotSqft: 8712, sqft: 1564, yearBuilt: 1967 }, { address: "2 Old Ln", price: 2690000, lotSqft: 7222, sqft: 2053, yearBuilt: 1951 }, { address: "3 Newer Ln", price: 4690000, lotSqft: 12000, sqft: 3842, yearBuilt: 1997 }] });
  assert.equal(wide.teardowns, 2);
  assert.equal(wide.yearBuiltMax, 1970);
  assert.equal(wide.bandLo, 2050000);
  assert.equal(wide.bandHi, 2700000);
});

test("no owner text says investor, local investor, or any other word the carriers block (2026-11-23: 'local investor' was blocked 15 of 16 times)", async () => {
  const { carrierFlags } = await import("./carrier-words.js");
  for (const t of [...OPEN_TEXTS, ...FOLLOW_TEXTS]) {
    assert.doesNotMatch(t, /\binvestor\b/i, t);
    assert.deepEqual(carrierFlags(t.replace(/\{[a-z]+\}/g, "x")), [], t);
  }
});

test("a first text the carrier bounced doesn't start the follow-up clock; the retry's send does", () => {
  const T0 = Date.parse("2026-11-24T18:00:00Z");
  const evs = [
    { type: "import", at: new Date(T0).toISOString() },
    { type: "lot_owner_queued", at: new Date(T0 + 1000).toISOString(), data: { step: "open" } },
    { type: "lot_owner_sent", at: new Date(T0 + 2000).toISOString(), data: { step: "open", draftId: "d1" } },
    { type: "send_failed", at: new Date(T0 + 7200000).toISOString(), data: { draftId: "d1", code: "30007" } },
  ];
  assert.match(nextOwnerStep({ events: evs, now: T0 + 3 * 86400000 }).why, /hasn't gone yet/);
  const retried = [...evs, { type: "lot_owner_sent", at: new Date(T0 + 8000000).toISOString(), data: { step: "open", draftId: "d2" } }];
  assert.equal(nextOwnerStep({ events: retried, now: T0 + 8000000 + 90000000 }).step, "follow");
});

// Clyde Hill, 2026-11-23: every wrong person ("I'm not George", "not my property")
// was texted at a number ranked 2 to 4, or came from a result of 10+ phones.
test("an owner is texted only at their own top-ranked cell; a landline on top, several matches or a crowded result means no text", async () => {
  const { ownerPhone } = await import("./lot-finder.js");
  const owner = { first: "Pat", last: "Example" };
  const ph = (number, type, rank, dnc = false) => ({ number, type, rank, dnc });
  const ok = ownerPhone({ persons: [{ first_name: "Pat", last_name: "Example", property_owner: true, phones: [ph("2065550101", "Mobile", 1), ph("2065550102", "Mobile", 2)] }, { first_name: "Lee", last_name: "Other", phones: [ph("2065550199", "Mobile", 1)] }] }, owner);
  assert.equal(ok.pick, "+12065550101");
  const land = ownerPhone({ persons: [{ first_name: "Pat", last_name: "Example", property_owner: true, phones: [ph("2065550100", "Landline", 1), ph("2065550101", "Mobile", 2)] }] }, owner);
  assert.equal(land.pick, null, "never the rank-2 cell under a landline");
  assert.match(land.why, /landline/);
  assert.match(ownerPhone({ persons: [{ first_name: "Pat", last_name: "Example", property_owner: true, phones: [ph("2065550101", "Mobile", 1, true)] }] }, owner).why, /do-not-call/);
  assert.equal(ownerPhone({ persons: [{ first_name: "Pat", last_name: "Example", phones: [ph("2065550101", "Mobile", 1)] }, { first_name: "Lee", last_name: "Other", phones: [ph("2065550199", "Mobile", 1)] }] }, owner).pick, "+12065550101", "matched by name when nobody is flagged");
  assert.match(ownerPhone({ persons: [{ first_name: "George", last_name: "Else", phones: [ph("2065550199", "Mobile", 1)] }] }, owner).why, /no one in the trace/);
  assert.match(ownerPhone({ persons: [{ first_name: "Sam", last_name: "Example", phones: [ph("2065550101", "Mobile", 1)] }, { first_name: "Jo", last_name: "Example", phones: [ph("2065550102", "Mobile", 1)] }] }, owner).why, /more than one person/);
  const many = Array.from({ length: 10 }, (_, i) => ph(`20655501${String(i).padStart(2, "0")}`, "Mobile", i + 1));
  assert.match(ownerPhone({ persons: [{ first_name: "Pat", last_name: "Example", phones: many }] }, owner).why, /matched 10 phones/);
  assert.equal(ownerPhone({ persons: [{ first_name: "Pat", last_name: "Example", deceased: true, property_owner: true, phones: [ph("2065550101", "Mobile", 1)] }] }, owner).why, "no match");
});

test("an owner whose house is in another town than the pocket is told their own town, never the pocket's", () => {
  assert.equal(placeName({ name: "Yarrow Point" }, { city: "Kirkland" }), "Kirkland");
  assert.equal(placeName({ name: "Yarrow Point" }, { city: "Hunts Point" }), "Hunts Point");
  assert.equal(placeName({ name: "Yarrow Point" }, { city: "Yarrow Point" }), "Yarrow Point");
  assert.equal(placeName({ name: "Enatai" }, { city: "Bellevue" }), "Enatai", "a Bellevue house in the Enatai pocket is in Enatai");
  assert.equal(placeName({ name: "Enatai" }, { city: "Mercer Island" }), "Mercer Island");
  assert.equal(placeName({ name: "Magnolia" }, { city: "SEATTLE" }), "Magnolia");
  assert.equal(placeName({ name: "Mercer Island" }, { city: "RENTON" }), "Renton");
  assert.equal(placeName({ name: "Medina" }, {}), "Medina");
  const t = lotOwnerText({ step: "open", first: "Pat", street: "1 Lakeview Ln", pocket: placeName({ name: "Yarrow Point" }, { city: "Kirkland" }) });
  assert.match(t, /Kirkland/);
  assert.doesNotMatch(t, /Yarrow Point/);
});

test("an owner's follow-up never reads like there's a note waiting for them", async () => {
  // 2026-11-30: "One more note on {street}…" drew "What is the note?" from an owner.
  const { FOLLOW_TEXTS, lotOwnerText } = await import("./lot-finder.js");
  for (let v = 0; v < FOLLOW_TEXTS.length; v++) {
    const t = lotOwnerText({ step: "follow", variant: v, first: "Robin", street: "100 Example Ave NE" });
    assert.doesNotMatch(t, /\bnote\b/i, t);
    assert.match(t, /100 Example Ave NE/);
  }
});

test("builders first holds both owner text kinds with its own words; owners on holds nothing", async () => {
  const { ownersPaused, ownerHolds, OWNERS_PAUSED_FLAG } = await import("./lot-finder.js");
  assert.equal(ownersPaused({}), true);
  assert.equal(ownersPaused({ focus: "both" }), false);
  const h = ownerHolds({ focus: "builders" }, Date.parse("2026-12-01T18:00:00Z"));
  assert.deepEqual([...h.keys()], ["lot_owner_open", "lot_owner_follow"]);
  assert.equal(h.get("lot_owner_follow").flag, OWNERS_PAUSED_FLAG);
  assert.equal(h.get("lot_owner_open").at, "2026-12-01T18:00:00.000Z");
  assert.equal(ownerHolds({ focus: "both" }).size, 0);
});

test("an owner whose own top cell is on the do-not-call list is texted only once Matt switches that on, and never a litigator or a landline", async () => {
  const { ownerPhone, dncRequalify } = await import("./lot-finder.js");
  assert.equal(normalizeLotFinder(undefined).textDncCells, false, "ships off");
  assert.equal(normalizeLotFinder({ textDncCells: true }).textDncCells, true);
  assert.equal(normalizeLotFinder({ textDncCells: "yes" }).textDncCells, false);
  const owner = { first: "Pat", last: "Example" };
  const ph = (number, type, rank, dnc = false) => ({ number, type, rank, dnc });
  const listed = { persons: [{ first_name: "Pat", last_name: "Example", property_owner: true, phones: [ph("2065550101", "Mobile", 1, true)] }] };
  assert.equal(ownerPhone(listed, owner).pick, null, "off: the listed cell is not texted");
  assert.equal(ownerPhone(listed, owner, { dncOk: true }).pick, "+12065550101", "on: the owner's own listed cell is texted");
  const sues = { persons: [{ first_name: "Pat", last_name: "Example", property_owner: true, litigator: true, phones: [ph("2065550101", "Mobile", 1, true)] }] };
  assert.equal(ownerPhone(sues, owner, { dncOk: true }).pick, null, "a litigator never");
  const land = { persons: [{ first_name: "Pat", last_name: "Example", property_owner: true, phones: [ph("2065550100", "Landline", 1, true), ph("2065550101", "Mobile", 2, true)] }] };
  assert.equal(ownerPhone(land, owner, { dncOk: true }).pick, null, "a landline on top still means no text");

  const phones = [{ number: "+12065550101", type: "mobile", dnc: true, litigator: false, rank: 1 }, { number: "+12065550102", type: "mobile", dnc: true, litigator: true, rank: 2 }];
  assert.deepEqual(reachable(phones).map((p) => p.number), []);
  assert.deepEqual(reachable(phones, { dncOk: true }).map((p) => p.number), ["+12065550101"]);

  // The owners dropped earlier for the list come back: the batch kept the scrubbed candidate, the lookup kept the phones.
  const batchRowDnc = { status: "no_phone", doc: { candidate: "+12065550101", whyNoPhone: "the owner's cell is on a do-not-call list" } };
  assert.deepEqual(dncRequalify(batchRowDnc)?.map((p) => [p.number, p.dnc]), [["+12065550101", true]]);
  const lookupRowDnc = { status: "no_phone", doc: { ownerPhones: [{ number: "+12065550109", type: "mobile", dnc: true, litigator: false, rank: 1 }, { number: "+12065550100", type: "landline", dnc: false, litigator: false, rank: 2 }], whyNoPhone: "the owner's top number is on a do-not-call list" } };
  assert.deepEqual(dncRequalify(lookupRowDnc)?.map((p) => p.number), ["+12065550109"]);
  assert.equal(dncRequalify({ status: "no_phone", doc: { candidate: "+12065550101", whyNoPhone: "a litigator" } }), null);
  assert.equal(dncRequalify({ status: "no_phone", doc: { ownerPhones: [{ number: "+12065550100", type: "landline", rank: 1 }], whyNoPhone: "the owner's top number is a landline" } }), null);
  assert.equal(dncRequalify({ status: "no_phone", doc: { ownerPhones: [{ number: "+12065550109", type: "mobile", dnc: true, litigator: true, rank: 1 }], whyNoPhone: "cells on a do-not-call list, or a litigator" } }), null, "an older row's litigator flag still keeps it out");
  assert.equal(dncRequalify({ status: "imported", doc: { candidate: "+12065550101", whyNoPhone: "the owner's cell is on a do-not-call list" } }), null, "only no-phone rows");
});

test("an owner with no first name gets a first text with no bare greeting, so it goes out instead of waiting as reading like a machine", async () => {
  const { voiceFlags } = await import("./voice.js");
  for (let i = 0; i < OPEN_TEXTS.length; i++) {
    const t = lotOwnerText({ step: "open", variant: i, first: "", street: "9 Lakeview Ln", pocket: "Clyde Hill" });
    assert.doesNotMatch(t, /^(Hi|Hey|Hello)\s*[,.!]/i, t);
    assert.match(t, /^[A-Z]/, `starts with a capital: ${t}`);
    assert.ok(t.includes("9 Lakeview Ln") && t.includes("Clyde Hill"), t);
    const flags = voiceFlags({ text: t, channel: "sms", kind: "lot_owner_open" }).map((f) => f.text || f.message || String(f));
    assert.ok(!flags.some((f) => /greeting with no name/.test(f)), `${t} → ${flags.join("; ")}`);
  }
  for (let i = 0; i < FOLLOW_TEXTS.length; i++) {
    const f = lotOwnerText({ step: "follow", variant: i, first: "", street: "9 Lakeview Ln" });
    assert.doesNotMatch(f, /^(Hi|Hey|Hello)\s*[,.!]/i, f);
  }
});

test("an owner's follow-up quotes Zillow's number only when it's under 90% of the county's land value, with no dollar sign", async () => {
  const { voiceFlags } = await import("./voice.js");
  const { zestimateQuote, FOLLOW_QUOTE_TEXTS, ZESTIMATE_LAND_SHARE } = await import("./lot-finder.js");
  assert.equal(normalizeLotFinder(undefined).quoteZestimate, false, "ships off");
  assert.equal(normalizeLotFinder({ quoteZestimate: true }).quoteZestimate, true);
  assert.equal(normalizeLotFinder({ quoteZestimate: "yes" }).quoteZestimate, false);
  assert.equal(ZESTIMATE_LAND_SHARE, 0.9);

  assert.equal(zestimateQuote({ zestimate: 1_496_300, landValue: 2_000_000 }), 1_500_000, "rounded to the nearest 10k");
  assert.equal(zestimateQuote({ zestimate: 1_800_000, landValue: 2_000_000 }), 1_800_000, "exactly 90% still quotes");
  assert.equal(zestimateQuote({ zestimate: 1_850_000, landValue: 2_000_000 }), null, "over 90% of the land: no number");
  assert.equal(zestimateQuote({ zestimate: 3_100_000, landValue: 2_000_000 }), null, "worth more than the land: no number");
  assert.equal(zestimateQuote({ zestimate: 1_500_000, landValue: null }), null, "no county land value: no number");
  assert.equal(zestimateQuote({ zestimate: 0, landValue: 2_000_000 }), null, "no Zestimate: no number");

  for (let v = 0; v < FOLLOW_QUOTE_TEXTS.length; v++) {
    const t = lotOwnerText({ step: "follow", variant: v, first: "Robin", street: "100 Example Ave NE", quote: 1_500_000 });
    assert.match(t, /1\.5M/, t);
    assert.match(t, /pay close to/, t);
    assert.doesNotMatch(t, /\$/, t);
    assert.ok(t.length <= 160, `${t.length}: ${t}`);
    const hard = voiceFlags({ text: t, channel: "sms", kind: "lot_owner_follow" }).filter((x) => x.level === "hard");
    assert.deepEqual(hard, [], t);
    const k = lotOwnerText({ step: "follow", variant: v, first: "", street: "100 Example Ave NE", quote: 950_000 });
    assert.match(k, /950k/, k);
    assert.match(k, /^[A-Z0-9]/, k);
  }
  // No quote: the plain follow-up, word for word.
  assert.equal(lotOwnerText({ step: "follow", variant: 0, first: "Robin", street: "100 Example Ave NE", quote: null }),
    lotOwnerText({ step: "follow", variant: 0, first: "Robin", street: "100 Example Ave NE" }));
  // The first text never carries the number.
  assert.doesNotMatch(lotOwnerText({ step: "open", variant: 0, first: "Robin", street: "100 Example Ave NE", pocket: "Clyde Hill", quote: 1_500_000 }), /1\.5M/);
  // Too long with the number: the plain follow-up instead of a held text.
  const long = lotOwnerText({ step: "follow", variant: 0, first: "Maximiliana", street: "12345 Northeast Lake Washington Boulevard Southeast Unit 1200", quote: 1_500_000 });
  assert.ok(long.length <= 160 || !/1\.5M/.test(long), long);
});
