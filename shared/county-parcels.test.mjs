// county-parcels.test.mjs — the free county parcels: which houses are a
// pocket's teardowns, who owns them, and who we trace. Names and addresses
// are made up.
//
//   node --test county-parcels.test.mjs

import test from "node:test";
import assert from "node:assert/strict";
import { kcPin, csvLine, kcDate, kcStreet, kcName, ownerOfRecord, kcMail, countyOwner, ownerStreetKey } from "./county-parcels.js";

const NOW = Date.parse("2026-11-30T18:00:00Z");
const pocket = { id: "yarrow", name: "Yarrow Point", lotSqftMin: 7217, yearBuiltMax: 1980, yearsOwnedMin: 5, landValueMin: 0, towns: [] };
const parcel = (over = {}) => ({ PIN: "1234560010", ADDR_FULL: "9100 NE 40TH ST", CTYNAME: "YARROW POINT", POSTALCTYNAME: "BELLEVUE", ZIP5: "98004",
  LOTSQFT: 15000, APPRLNDVAL: 2400000, PREUSE_DESC: "Single Family(Res Use/Zone)                       ", ...over });
const house = [{ yearBuilt: 1958, sqft: 2200 }];
const bought = (over = {}) => ({ date: "06/14/1994", price: 410000, buyer: "EXAMPLE DANA R+LEE", seller: "OLDER OWNER", instrument: "3", ...over });

test("the parcel number, a quoted line, a deed date and a street read the way the county writes them", () => {
  assert.equal(kcPin("123456", "10"), "1234560010");
  assert.equal(kcPin(" 23456", "0001"), "0234560001");
  assert.deepEqual(csvLine('"123456","0010","SMITH, ""JR"" PAT","  1958"'), ["123456", "0010", 'SMITH, "JR" PAT', "1958"]);
  assert.equal(kcDate("02/22/2017"), Date.UTC(2017, 1, 22));
  assert.equal(kcDate("not a date"), 0);
  assert.equal(kcStreet("9100 NE 40TH ST"), "9100 NE 40th St");
  assert.equal(kcStreet("2550 34TH AVE W"), "2550 34th Ave W");
});

test("a deed's 'LAST FIRST+SPOUSE' is the first owner by name; a trust stays a trust", () => {
  assert.deepEqual(kcName("EXAMPLE DANA R+LEE"), { first: "Dana", last: "Example", company: "", person: true });
  assert.deepEqual(kcName("SAMPLE JORDAN+SAMPLE CASEY"), { first: "Jordan", last: "Sample", company: "", person: true });
  assert.equal(kcName("EXAMPLE FAMILY TRUST").person, false);
  assert.equal(kcName("EXAMPLE FAMILY TRUST").company, "Example Family Trust");
  assert.equal(kcName("LAKEVIEW HOLDINGS LLC").person, false);
  assert.equal(kcName("").person, false);
});

test("a quit claim into their own trust doesn't make a 30-year owner look new, and the person who signed it is the one we trace", () => {
  const rec = ownerOfRecord([
    bought(),
    { date: "03/02/2023", price: 0, buyer: "EXAMPLE FAMILY TRUST", seller: "EXAMPLE DANA R+LEE", instrument: "15" },
  ]);
  assert.equal(rec.owner, "EXAMPLE FAMILY TRUST");
  assert.equal(rec.traceName, "EXAMPLE DANA R+LEE");
  assert.equal(rec.via, "deeded into their trust");
  assert.equal(rec.boughtAt, kcDate("06/14/1994"), "the clock starts at the purchase, not the quit claim");
  const row = countyOwner({ parcel: parcel(), buildings: house, sales: [bought(), { date: "03/02/2023", price: 0, buyer: "EXAMPLE FAMILY TRUST", seller: "EXAMPLE DANA R+LEE", instrument: "15" }], pocket, now: NOW }).row;
  assert.ok(row, "kept: owned since 1994");
  assert.equal(row.doc.person, true);
  assert.equal(row.doc.last, "Example");
  assert.equal(row.doc.ownerOfRecord, "Example Family Trust");
});

test("an LLC that bought it outright is traced by address, not as a person", () => {
  const rec = ownerOfRecord([bought({ buyer: "LAKEVIEW HOLDINGS LLC", date: "05/01/2015", price: 1500000 })]);
  assert.equal(rec.via, "entity");
  const { row } = countyOwner({ parcel: parcel(), buildings: house, sales: [bought({ buyer: "LAKEVIEW HOLDINGS LLC", date: "05/01/2015", price: 1500000 })], pocket, now: NOW });
  assert.equal(row.doc.person, false);
  assert.equal(row.doc.company, "Lakeview Holdings LLC");
});

test("the owner row has the house, the mailing address and the facts the lot finder reads", () => {
  const { row } = countyOwner({ parcel: parcel(), buildings: house, sales: [bought()], account: { line: "PO BOX 1234", cityState: "SEATTLE WA", zip: "98101" }, pocket, now: NOW });
  assert.equal(row.ownerKey, "kc:1234560010");
  assert.equal(row.pocketId, "yarrow");
  assert.deepEqual(row.doc.house, { street: "9100 NE 40th St", city: "Bellevue", state: "WA", zip: "98004" });
  assert.deepEqual(row.doc.mail, { street: "Po Box 1234", city: "Seattle", state: "WA", zip: "98101" });
  assert.equal(row.doc.yearBuilt, 1958);
  assert.equal(row.doc.lotSqft, 15000);
  assert.equal(row.doc.lastSaleDate, "1994-06-14");
  assert.equal(row.doc.town, "Yarrow Point");
  assert.equal(row.doc.source, "king-county");
  assert.equal(kcMail({ line: "", cityState: "SEATTLE WA", zip: "98101" }), null);
});

test("not a teardown: a condo, a small lot, a newer house, a recent buyer, or no house on file", () => {
  const why = (over, extra = {}) => countyOwner({ parcel: parcel(over), buildings: house, sales: [bought()], pocket, now: NOW, ...extra }).why;
  assert.equal(why({ PREUSE_DESC: "Condominium(Residential)" }), "not a house");
  assert.equal(why({ LOTSQFT: 6000 }), "lot too small");
  assert.equal(why({}, { buildings: [{ yearBuilt: 1999, sqft: 4000 }] }), "built too late");
  assert.equal(why({}, { sales: [bought({ date: "08/01/2023" })] }), "bought too recently");
  assert.equal(why({}, { buildings: [] }), "no house on file");
});

test("a pocket's land-value floor and its towns cut the circle down to the nice parts", () => {
  const p = { ...pocket, landValueMin: 1850000, towns: ["Yarrow Point", "Hunts Point"] };
  assert.equal(countyOwner({ parcel: parcel({ APPRLNDVAL: 1200000 }), buildings: house, sales: [bought()], pocket: p, now: NOW }).why, "land value under the pocket's");
  assert.equal(countyOwner({ parcel: parcel({ CTYNAME: "KIRKLAND", POSTALCTYNAME: "KIRKLAND" }), buildings: house, sales: [bought()], pocket: p, now: NOW }).why, "outside the pocket's towns");
  assert.ok(countyOwner({ parcel: parcel(), buildings: house, sales: [bought()], pocket: p, now: NOW }).row);
});

test("the city, a club or a church isn't a seller", () => {
  assert.equal(countyOwner({ parcel: parcel(), buildings: house, sales: [bought({ buyer: "EXAMPLE CITY OF" })], pocket, now: NOW }).why, "a public or club owner");
  assert.equal(countyOwner({ parcel: parcel(), buildings: house, sales: [bought({ buyer: "LAKESIDE GOLF & COUNTRY CLUB" })], pocket, now: NOW }).why, "a public or club owner");
});

test("a house with no deed on file has been owned a long time", () => {
  const { row } = countyOwner({ parcel: parcel(), buildings: house, sales: [], pocket, now: NOW });
  assert.ok(row);
  assert.equal(row.doc.person, false, "no name to trace: it goes by address");
});

test("the same street matches whichever source found it", () => {
  assert.equal(ownerStreetKey("9100 NE 40th St, Bellevue, WA"), ownerStreetKey("9100 Northeast 40th Street"));
  assert.notEqual(ownerStreetKey("9100 NE 40th St"), ownerStreetKey("9102 NE 40th St"));
});
